import { Storage, File } from "@google-cloud/storage";
import { Readable } from "stream";
import { randomUUID } from "crypto";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

export const objectStorageClient = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: {
        type: "json",
        subject_token_field_name: "access_token",
      },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

export class ObjectNotFoundError extends Error {
  constructor() {
    super("Object not found");
    this.name = "ObjectNotFoundError";
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

/**
 * Parse a single-range `Range` header against a known content size.
 *
 * Returns:
 *   - `{ start, end }` (inclusive) for a satisfiable single byte range.
 *   - `"unsatisfiable"` if the header explicitly asked for `bytes=…`
 *     but the range is malformed or starts past EOF (HTTP 416). This
 *     matches the task #186 contract: "reject malformed or
 *     unsatisfiable ranges with 416".
 *   - `"ignore"` only for headers that don't use the `bytes=` unit at
 *     all (e.g. `chunks=0-1`) — per RFC 7233 §3.1 servers MUST ignore
 *     a Range with an unrecognized unit, since 416 only applies to
 *     bytes ranges. Multi-range bytes requests also fall here for
 *     safety (we don't emit multipart/byteranges).
 */
function parseRangeHeader(
  header: string,
  size: number,
): { start: number; end: number } | "unsatisfiable" | "ignore" {
  const trimmed = header.trim();
  // Anything that isn't a `bytes=` request is an unknown range unit
  // and must be ignored per RFC 7233 §3.1. This is the only path
  // that returns "ignore" — once the client uses the bytes unit,
  // any malformed or unsatisfiable spec is a 416.
  if (!/^bytes=/i.test(trimmed)) return "ignore";

  // We only support single byte-range requests. Multi-range
  // (`bytes=0-100,200-300`) is rare, complex (multipart/byteranges),
  // and AVPlayer never asks for it. Ignore rather than reject.
  if (trimmed.includes(",")) return "ignore";

  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return "unsatisfiable";
  const startStr = match[1];
  const endStr = match[2];
  if (startStr === "" && endStr === "") return "unsatisfiable";

  let start: number;
  let end: number;

  if (startStr === "") {
    // Suffix range: `bytes=-N` → last N bytes.
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return "unsatisfiable";
    if (size === 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startStr);
    if (!Number.isFinite(start) || start < 0) return "unsatisfiable";
    if (start >= size) return "unsatisfiable";
    if (endStr === "") {
      end = size - 1;
    } else {
      end = Number(endStr);
      if (!Number.isFinite(end) || end < start) return "unsatisfiable";
      end = Math.min(end, size - 1);
    }
  }

  return { start, end };
}

export class ObjectStorageService {
  constructor() {}

  getPublicObjectSearchPaths(): Array<string> {
    const pathsStr = process.env.PUBLIC_OBJECT_SEARCH_PATHS || "";
    const paths = Array.from(
      new Set(
        pathsStr
          .split(",")
          .map((path) => path.trim())
          .filter((path) => path.length > 0)
      )
    );
    if (paths.length === 0) {
      throw new Error(
        "PUBLIC_OBJECT_SEARCH_PATHS not set. Create a bucket in 'Object Storage' " +
          "tool and set PUBLIC_OBJECT_SEARCH_PATHS env var (comma-separated paths)."
      );
    }
    return paths;
  }

  getPrivateObjectDir(): string {
    const dir = process.env.PRIVATE_OBJECT_DIR || "";
    if (!dir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }
    return dir;
  }

  async searchPublicObject(filePath: string): Promise<File | null> {
    for (const searchPath of this.getPublicObjectSearchPaths()) {
      const fullPath = `${searchPath}/${filePath}`;

      const { bucketName, objectName } = parseObjectPath(fullPath);
      const bucket = objectStorageClient.bucket(bucketName);
      const file = bucket.file(objectName);

      const [exists] = await file.exists();
      if (exists) {
        return file;
      }
    }

    return null;
  }

  async downloadObject(
    file: File,
    options: { cacheTtlSec?: number; rangeHeader?: string | string[] } = {},
  ): Promise<Response> {
    const cacheTtlSec = options.cacheTtlSec ?? 3600;
    const [metadata] = await file.getMetadata();
    const sizeRaw = metadata.size;
    const size = sizeRaw != null ? Number(sizeRaw) : null;
    const contentType =
      (metadata.contentType as string) || "application/octet-stream";

    // `Accept-Ranges: bytes` on every response so AVPlayer (iOS) and
    // any other range-aware client knows the server supports byte
    // ranges. Without this header, AVPlayer treats the asset as
    // non-streamable and silently gives up — that's the bug behind
    // the dead in-app voice-note play button on iPhone.
    const baseHeaders: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": `private, max-age=${cacheTtlSec}`,
      "Accept-Ranges": "bytes",
    };

    const rangeHeaderRaw = Array.isArray(options.rangeHeader)
      ? options.rangeHeader[0]
      : options.rangeHeader;

    if (rangeHeaderRaw && size != null && Number.isFinite(size)) {
      const parsed = parseRangeHeader(rangeHeaderRaw, size);
      if (parsed === "unsatisfiable") {
        return new Response(null, {
          status: 416,
          headers: {
            ...baseHeaders,
            "Content-Range": `bytes */${size}`,
          },
        });
      }
      if (parsed && parsed !== "ignore") {
        const { start, end } = parsed;
        const partial = file.createReadStream({ start, end });
        const partialWeb = Readable.toWeb(partial) as ReadableStream;
        return new Response(partialWeb, {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Range": `bytes ${start}-${end}/${size}`,
            "Content-Length": String(end - start + 1),
          },
        });
      }
      // "ignore" — malformed Range. Per RFC 7233 fall through to a
      // normal 200 response with the full body.
    }

    const headers: Record<string, string> = { ...baseHeaders };
    if (size != null && Number.isFinite(size)) {
      headers["Content-Length"] = String(size);
    }

    const nodeStream = file.createReadStream();
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    return new Response(webStream, { headers });
  }

  async getObjectEntityUploadURL(): Promise<string> {
    const privateObjectDir = this.getPrivateObjectDir();

    const objectId = randomUUID();
    const fullPath = `${privateObjectDir}/uploads/${objectId}`;

    const { bucketName, objectName } = parseObjectPath(fullPath);

    return signObjectURL({
      bucketName,
      objectName,
      method: "PUT",
      ttlSec: 900,
    });
  }

  async getObjectEntityFile(objectPath: string): Promise<File> {
    if (!objectPath.startsWith("/objects/")) {
      throw new ObjectNotFoundError();
    }

    const parts = objectPath.slice(1).split("/");
    if (parts.length < 2) {
      throw new ObjectNotFoundError();
    }

    const entityId = parts.slice(1).join("/");
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith("/")) {
      entityDir = `${entityDir}/`;
    }
    const objectEntityPath = `${entityDir}${entityId}`;
    const { bucketName, objectName } = parseObjectPath(objectEntityPath);
    const bucket = objectStorageClient.bucket(bucketName);
    const objectFile = bucket.file(objectName);
    const [exists] = await objectFile.exists();
    if (!exists) {
      throw new ObjectNotFoundError();
    }
    return objectFile;
  }

  // Default TTL is 24 hours (86 400 s). This is intentionally longer than
  // the previous 1-hour default: TanStack Query caches feed responses, so a
  // user who leaves the app open for more than the TTL will see images stop
  // loading silently as the signed URLs expire. 24 hours matches the maximum
  // practical browser session length and remains within the suggested range
  // (6–24 h) from the security threat model. If a signed URL leaks the
  // exposure window is bounded to at most one day, which is an acceptable
  // tradeoff given URLs are already gated behind authenticated feed requests.
  async getSignedGetUrl(objectPath: string, ttlSec: number = 86400): Promise<string> {
    if (!objectPath.startsWith("/objects/")) {
      return objectPath;
    }

    const parts = objectPath.slice(1).split("/");
    if (parts.length < 2) {
      return objectPath;
    }

    const entityId = parts.slice(1).join("/");
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith("/")) {
      entityDir = `${entityDir}/`;
    }
    const objectEntityPath = `${entityDir}${entityId}`;
    const { bucketName, objectName } = parseObjectPath(objectEntityPath);

    return signObjectURL({
      bucketName,
      objectName,
      method: "GET",
      ttlSec,
    });
  }

  normalizeObjectEntityPath(rawPath: string): string {
    if (!rawPath.startsWith("https://storage.googleapis.com/")) {
      return rawPath;
    }

    const url = new URL(rawPath);
    const rawObjectPath = url.pathname;

    let objectEntityDir = this.getPrivateObjectDir();
    if (!objectEntityDir.endsWith("/")) {
      objectEntityDir = `${objectEntityDir}/`;
    }

    if (!rawObjectPath.startsWith(objectEntityDir)) {
      return rawObjectPath;
    }

    const entityId = rawObjectPath.slice(objectEntityDir.length);
    return `/objects/${entityId}`;
  }
}

function parseObjectPath(path: string): {
  bucketName: string;
  objectName: string;
} {
  if (!path.startsWith("/")) {
    path = `/${path}`;
  }
  const pathParts = path.split("/");
  if (pathParts.length < 3) {
    throw new Error("Invalid path: must contain at least a bucket name");
  }

  const bucketName = pathParts[1];
  const objectName = pathParts.slice(2).join("/");

  return {
    bucketName,
    objectName,
  };
}

async function signObjectURL({
  bucketName,
  objectName,
  method,
  ttlSec,
}: {
  bucketName: string;
  objectName: string;
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  ttlSec: number;
}): Promise<string> {
  const request = {
    bucket_name: bucketName,
    object_name: objectName,
    method,
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30_000),
    }
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign object URL, errorcode: ${response.status}, ` +
        `make sure you're running on Replit`
    );
  }

  const data = await response.json() as { signed_url: string };
  return data.signed_url;
}

const _storageService = new ObjectStorageService();

export async function resolveMediaUrl(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;

  let objectPath = url;

  // URLs stored in the DB may be absolute (e.g. "https://members.example.com/api/storage/objects/...")
  // because getObjectUrl() prefixes with the current origin at upload time. Extract just the
  // pathname so the signed-URL path below always receives a /objects/... path.
  if (/^https?:\/\//i.test(url)) {
    try {
      const { pathname } = new URL(url);
      if (pathname.startsWith("/api/storage/objects/")) {
        objectPath = pathname.replace("/api/storage/objects/", "/objects/");
      } else if (pathname.startsWith("/api/storage/public-objects/")) {
        objectPath = pathname.replace("/api/storage/public-objects/", "/objects/");
      }
    } catch {
      // Malformed URL — fall through and return as-is below.
    }
  } else if (url.startsWith("/api/storage/objects/")) {
    objectPath = url.replace("/api/storage/objects/", "/objects/");
  } else if (url.startsWith("/api/storage/public-objects/")) {
    objectPath = url.replace("/api/storage/public-objects/", "/objects/");
  }

  if (!objectPath.startsWith("/objects/")) return url;
  try {
    return await _storageService.getSignedGetUrl(objectPath);
  } catch (err) {
    // Log the actual signing error so we can diagnose it — previously silent.
    console.error(
      "[resolveMediaUrl] getSignedGetUrl failed — falling back to raw URL:",
      err instanceof Error ? err.message : err,
      { objectPath },
    );
    return url;
  }
}

export async function resolveMediaUrls(urls: string[] | null | undefined): Promise<string[] | null> {
  if (!urls || urls.length === 0) return urls ?? null;
  return Promise.all(urls.map(async (u) => (await resolveMediaUrl(u)) || u));
}
