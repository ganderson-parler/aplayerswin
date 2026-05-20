import { Router, type IRouter, type Request, type Response } from "express";
import { Readable } from "stream";
import {
  RequestUploadUrlBody,
  RequestUploadUrlResponse,
} from "@workspace/api-zod";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { needsAudioTranscode, transcodeAudioToM4a, TRANSCODED_CONTENT_TYPE } from "../lib/audioTranscode";
import { requireAuth, requireAuthWithQueryToken } from "../shared/auth";
import { error } from "../shared/utils";
import { isPrivateObjectOwner } from "../shared/objectOwnership";
import { db } from "@workspace/db";
import { privateObjectUploads, cards } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();

const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
];

const ALLOWED_VIDEO_TYPES = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
];

const ALLOWED_AUDIO_TYPES = [
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/aac",
  "audio/x-m4a",
  "audio/m4a",
  // Bare opus is uncommon from MediaRecorder (which uses webm/ogg
  // containers) but accept it for parity with the transcoder's
  // detection set so a future native client emitting raw opus is not
  // rejected at /uploads/request-url before we'd transcode it.
  "audio/opus",
  "audio/x-opus",
];

const ALLOWED_DOCUMENT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
];

const ALLOWED_CONTENT_TYPES = [
  ...ALLOWED_IMAGE_TYPES,
  ...ALLOWED_VIDEO_TYPES,
  ...ALLOWED_AUDIO_TYPES,
  ...ALLOWED_DOCUMENT_TYPES,
];

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 500 * 1024 * 1024;
const MAX_AUDIO_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_SIZE = 25 * 1024 * 1024;

function getMaxSizeForType(contentType: string): number {
  if (ALLOWED_VIDEO_TYPES.includes(contentType)) return MAX_VIDEO_SIZE;
  if (ALLOWED_AUDIO_TYPES.includes(contentType)) return MAX_AUDIO_SIZE;
  if (ALLOWED_DOCUMENT_TYPES.includes(contentType)) return MAX_DOCUMENT_SIZE;
  return MAX_IMAGE_SIZE;
}

function categoryForType(contentType: string): string {
  if (ALLOWED_VIDEO_TYPES.includes(contentType)) return "Video";
  if (ALLOWED_AUDIO_TYPES.includes(contentType)) return "Audio";
  if (ALLOWED_DOCUMENT_TYPES.includes(contentType)) return "Document";
  return "Image";
}


router.post("/storage/uploads/request-url", requireAuth, async (req: Request, res: Response) => {
  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    error(res, "Missing or invalid required fields", 400);
    return;
  }

  try {
    const { name, size, contentType } = parsed.data;

    if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
      error(res, `File type '${contentType}' is not allowed. Supported: images (JPEG, PNG, GIF, WebP), videos (MP4, WebM, QuickTime), audio (WebM, MP4/M4A, MP3, OGG, WAV), and documents (PDF, Word, Excel, PowerPoint, plain text, CSV, RTF).`, 400);
      return;
    }

    const maxSize = getMaxSizeForType(contentType);
    if (size > maxSize) {
      const limitMB = maxSize / (1024 * 1024);
      error(res, `${categoryForType(contentType)} size exceeds maximum of ${limitMB}MB`, 400);
      return;
    }

    const uploadURL = await objectStorageService.getObjectEntityUploadURL();
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

    // Record upload ownership so the object-download route can enforce that
    // only the uploader (owner) can retrieve the file via this route.
    // Recipients of shared media (message attachments, card images, profiles)
    // access content through short-lived signed GCS URLs returned by the API
    // rather than this route, which prevents indefinite path-replay attacks.
    await db
      .insert(privateObjectUploads)
      .values({ objectPath, uploadedByUserId: req.user!.userId })
      .onConflictDoNothing();

    req.log.info(
      { userId: req.user!.userId, objectPath, fileName: name, contentType },
      "Upload URL generated"
    );

    res.json(
      RequestUploadUrlResponse.parse({
        uploadURL,
        objectPath,
        metadata: { name, size, contentType },
      }),
    );
  } catch (err: unknown) {
    req.log.error({ err }, "Error generating upload URL");
    error(res, "Failed to generate upload URL", 500);
  }
});

router.post("/storage/uploads/verify", requireAuth, async (req: Request, res: Response) => {
  const { objectPath } = req.body as { objectPath?: string };
  if (!objectPath || typeof objectPath !== "string") {
    error(res, "objectPath is required", 400);
    return;
  }

  // Ownership check: only the uploader (or an admin) may verify their own object.
  // This prevents a user from triggering post-upload processing (transcode, size
  // validation, metadata reads) against a path they did not upload.
  if (req.user!.role !== "admin") {
    let owned = false;
    try {
      owned = await isPrivateObjectOwner(objectPath, req.user!.userId);
    } catch (authErr: unknown) {
      req.log.error({ authErr, objectPath, userId: req.user!.userId }, "Error during verify ownership check");
      error(res, "Authorization check failed", 500);
      return;
    }
    if (!owned) {
      req.log.warn({ objectPath, userId: req.user!.userId }, "Verify denied — not the object owner");
      error(res, "Access denied", 403);
      return;
    }
  }

  try {
    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);
    const [metadata] = await objectFile.getMetadata();

    const actualSize = Number(metadata.size ?? 0);
    const actualContentType = String(metadata.contentType ?? "");

    if (actualContentType && !ALLOWED_CONTENT_TYPES.includes(actualContentType)) {
      await objectFile.delete({ ignoreNotFound: true });
      req.log.warn(
        { objectPath, actualContentType, userId: req.user!.userId },
        "Uploaded object has disallowed content type — deleted"
      );
      error(res, `Uploaded file type '${actualContentType}' is not allowed`, 400);
      return;
    }

    const maxSize = getMaxSizeForType(actualContentType || "application/octet-stream");
    if (actualSize > maxSize) {
      await objectFile.delete({ ignoreNotFound: true });
      const limitMB = maxSize / (1024 * 1024);
      req.log.warn(
        { objectPath, actualSize, maxSize, userId: req.user!.userId },
        "Uploaded object exceeds size limit — deleted"
      );
      error(res, `Uploaded file exceeds ${limitMB}MB limit`, 400);
      return;
    }

    // Audio transcode pass: WebM/Opus/OGG cannot be decoded by iOS
    // AVPlayer, so we re-encode unsupported audio uploads to AAC inside
    // an MP4 container at this point. iOS-friendly formats (m4a, mp3,
    // wav, aac) are passed through untouched. We do this here, on the
    // verify hop, so the JS upload pipeline is unchanged: the client
    // PUTs whatever its MediaRecorder produced, then the verify call
    // returns the (possibly rewritten) content-type alongside the new
    // size. The same object path keeps serving the now-playable bytes.
    let finalSize = actualSize;
    let finalContentType = actualContentType;
    if (needsAudioTranscode(actualContentType)) {
      try {
        const sourceChunks: Buffer[] = [];
        await new Promise<void>((resolve, reject) => {
          objectFile
            .createReadStream()
            .on("data", (c: Buffer) => sourceChunks.push(c))
            .on("end", () => resolve())
            .on("error", reject);
        });
        const sourceBuf = Buffer.concat(sourceChunks);

        const { data: transcoded, contentType: newType } =
          await transcodeAudioToM4a(sourceBuf);

        // Overwrite the same object with the AAC/m4a bytes and update
        // its content-type metadata so subsequent GETs serve a
        // playable file.
        await objectFile.save(transcoded, {
          contentType: newType,
          resumable: false,
          metadata: { contentType: newType },
        });
        finalSize = transcoded.length;
        finalContentType = newType;
        req.log.info(
          {
            objectPath,
            from: actualContentType,
            to: TRANSCODED_CONTENT_TYPE,
            inputBytes: sourceBuf.length,
            outputBytes: transcoded.length,
            userId: req.user!.userId,
          },
          "Transcoded audio upload to iOS-compatible AAC/m4a",
        );
      } catch (transcodeErr: unknown) {
        await objectFile.delete({ ignoreNotFound: true });
        const msg =
          transcodeErr instanceof Error ? transcodeErr.message : String(transcodeErr);
        req.log.error(
          { objectPath, contentType: actualContentType, err: msg, userId: req.user!.userId },
          "Failed to transcode audio upload — deleted",
        );
        error(res, `Voice note transcoding failed: ${msg}`, 500);
        return;
      }
    }

    res.json({ verified: true, size: finalSize, contentType: finalContentType });
  } catch (err: unknown) {
    if (err instanceof ObjectNotFoundError) {
      error(res, "Object not found — upload may not have completed", 404);
      return;
    }
    req.log.error({ err }, "Error verifying upload");
    error(res, "Failed to verify upload", 500);
  }
});

/**
 * Pipe a downloaded-object Response into the Express res. Honors HEAD
 * by writing only the headers (the body stream is destroyed without
 * being piped, freeing the GCS connection).
 */
// `Response` is shadowed in this file by Express's `Response` import.
// Alias the Web/Fetch global so the helper signature stays unambiguous.
type FetchResponse = globalThis.Response;

function pipeDownloadResponse(req: Request, res: Response, response: FetchResponse): void {
  res.status(response.status);
  response.headers.forEach((value, key) => res.setHeader(key, value));

  if (req.method === "HEAD") {
    if (response.body) {
      // Don't actually transfer bytes — close the upstream stream so
      // we don't hold a GCS read open for nothing.
      response.body.cancel().catch(() => {});
    }
    res.end();
    return;
  }

  if (response.body) {
    const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
    nodeStream.pipe(res);
  } else {
    res.end();
  }
}

async function handlePublicObject(req: Request, res: Response): Promise<void> {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;
    const file = await objectStorageService.searchPublicObject(filePath);
    if (!file) {
      error(res, "File not found", 404);
      return;
    }

    const response = await objectStorageService.downloadObject(file, {
      rangeHeader: req.headers.range,
    });
    pipeDownloadResponse(req, res, response);
  } catch (err: unknown) {
    req.log.error({ err }, "Error serving public object");
    error(res, "Failed to serve public object", 500);
  }
}

async function handlePrivateObject(req: Request, res: Response): Promise<void> {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;
    const objectPath = `/objects/${wildcardPath}`;

    const userId = req.user!.userId;
    const userRole = req.user!.role;

    // Admins bypass per-object authorization — they have platform-wide access.
    if (userRole !== "admin") {
      let authorized = false;
      try {
        authorized = await isPrivateObjectOwner(objectPath, userId);
      } catch (authErr: unknown) {
        req.log.error({ authErr, objectPath, userId }, "Error during object authorization check");
        error(res, "Authorization check failed", 500);
        return;
      }

      // Second chance: if the user doesn't own the object, check if it is
      // referenced in any published card's media_urls. Card media is shared
      // content — access is already gated at the feed level. When resolveMediaUrl
      // fails to generate a GCS signed URL (e.g., sidecar unreachable) the API
      // falls back to returning this raw /api/storage/objects/... URL. Any
      // authenticated member must still be able to load it.
      if (!authorized) {
        try {
          const [cardRef] = await db
            .select({ id: cards.id })
            .from(cards)
            .where(
              sql`EXISTS (
                SELECT 1 FROM unnest(${cards.mediaUrls}) AS url
                WHERE url LIKE ${"%" + wildcardPath}
              )`
            )
            .limit(1);
          if (cardRef) {
            authorized = true;
          }
        } catch (cardCheckErr: unknown) {
          req.log.error({ cardCheckErr, objectPath }, "Error during card media authorization check");
        }
      }

      if (!authorized) {
        req.log.warn({ objectPath, userId }, "Object access denied — not authorized");
        error(res, "Access denied", 403);
        return;
      }
    }

    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

    const response = await objectStorageService.downloadObject(objectFile, {
      rangeHeader: req.headers.range,
    });
    pipeDownloadResponse(req, res, response);
  } catch (err: unknown) {
    if (err instanceof ObjectNotFoundError) {
      req.log.warn({ err }, "Object not found");
      error(res, "Object not found", 404);
      return;
    }
    req.log.error({ err }, "Error serving object");
    error(res, "Failed to serve object", 500);
  }
}

router.get("/storage/public-objects/*filePath", handlePublicObject);
router.head("/storage/public-objects/*filePath", handlePublicObject);

router.get(
  "/storage/objects/*path",
  requireAuthWithQueryToken,
  handlePrivateObject,
);
router.head(
  "/storage/objects/*path",
  requireAuthWithQueryToken,
  handlePrivateObject,
);

export default router;
