import { S3Client, GetObjectCommand, ListObjectsV2Command, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const R2_ACCOUNT_ENDPOINT = process.env.R2_ACCOUNT_ENDPOINT;
const R2_BUCKET = process.env.R2_BUCKET;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;

let cachedClient: S3Client | null = null;

export function isR2Configured(): boolean {
  return !!(
    R2_ACCOUNT_ENDPOINT &&
    R2_BUCKET &&
    R2_ACCESS_KEY_ID &&
    R2_SECRET_ACCESS_KEY
  );
}

export function getR2Bucket(): string | null {
  return R2_BUCKET ?? null;
}

function getClient(): S3Client {
  if (!isR2Configured()) {
    throw new Error(
      "R2 is not configured — set R2_ACCOUNT_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY",
    );
  }
  if (!cachedClient) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: R2_ACCOUNT_ENDPOINT!,
      credentials: {
        accessKeyId: R2_ACCESS_KEY_ID!,
        secretAccessKey: R2_SECRET_ACCESS_KEY!,
      },
      forcePathStyle: true,
    });
  }
  return cachedClient;
}

/**
 * Generate a short-lived presigned GET URL for a recording stored in R2.
 * The key may have a leading slash, leading bucket prefix, or a full
 * `s3://bucket/...` URL — they are all normalised here.
 */
export async function getRecordingPlaybackUrl(
  key: string,
  ttlSeconds = 3600,
): Promise<string> {
  const client = getClient();
  const bucket = R2_BUCKET!;
  const cleanKey = normalizeR2Key(key, bucket);
  return getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: bucket, Key: cleanKey }),
    { expiresIn: ttlSeconds },
  );
}

export function normalizeR2Key(raw: string, bucket: string): string {
  let key = raw.trim();
  if (key.startsWith("s3://") || key.startsWith("r2://")) {
    const schemeEnd = key.indexOf("://") + 3;
    const without = key.slice(schemeEnd);
    const slash = without.indexOf("/");
    key = slash === -1 ? "" : without.slice(slash + 1);
  } else if (/^https?:\/\//i.test(key)) {
    try {
      const u = new URL(key);
      let path = u.pathname.replace(/^\/+/, "");
      if (path.startsWith(`${bucket}/`)) path = path.slice(bucket.length + 1);
      key = decodeURIComponent(path);
    } catch {
      /* fall through */
    }
  }
  if (key.startsWith("/")) key = key.slice(1);
  if (key.startsWith(`${bucket}/`)) key = key.slice(bucket.length + 1);
  return key;
}

/**
 * 100ms sometimes reports a recording_path that omits an intermediate
 * directory level (e.g. the timestamp folder). When the normalised key
 * doesn't exist, we extract the filename, list the parent prefix, and
 * look for a matching object. Returns the corrected key or the original
 * if no match is found.
 */
/**
 * List all objects under a given prefix in R2.
 */
export async function listR2Objects(prefix: string, maxKeys = 100): Promise<{ key: string; size: number }[]> {
  if (!isR2Configured()) return [];
  const client = getClient();
  const bucket = R2_BUCKET!;
  const list = await client.send(
    new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: maxKeys }),
  );
  return (list.Contents ?? [])
    .filter((o) => o.Key && o.Size != null)
    .map((o) => ({ key: o.Key!, size: o.Size! }));
}

/**
 * Download an object from R2 as a UTF-8 string.
 */
export async function downloadR2Object(key: string): Promise<string | null> {
  if (!isR2Configured()) return null;
  const client = getClient();
  const bucket = R2_BUCKET!;
  try {
    const resp = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return (await resp.Body?.transformToString("utf-8")) ?? null;
  } catch {
    return null;
  }
}

export async function resolveR2Key(candidateKey: string): Promise<string> {
  if (!isR2Configured()) return candidateKey;
  const client = getClient();
  const bucket = R2_BUCKET!;

  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: candidateKey }));
    return candidateKey;
  } catch {
    // Key doesn't exist — try prefix search
  }

  const filename = candidateKey.split("/").pop();
  if (!filename) return candidateKey;

  const parentPrefix = candidateKey.slice(0, candidateKey.lastIndexOf(filename));

  try {
    const list = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: parentPrefix,
        MaxKeys: 50,
      }),
    );
    const match = list.Contents?.find((obj) => obj.Key?.endsWith(filename));
    if (match?.Key) {
      console.log("[r2] resolved key via prefix search", {
        candidate: candidateKey,
        resolved: match.Key,
      });
      return match.Key;
    }
  } catch (err) {
    console.warn("[r2] prefix search failed:", err);
  }

  return candidateKey;
}
