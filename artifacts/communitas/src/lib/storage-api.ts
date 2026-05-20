import { getApiBaseUrl } from "./capacitor";

const TOKEN_KEY = "lns_auth_token";

function getHeaders(): Record<string, string> {
  const token = localStorage.getItem(TOKEN_KEY);
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export interface UploadUrlResponse {
  uploadURL: string;
  objectPath: string;
  metadata: {
    name: string;
    size: number;
    contentType: string;
  };
}

export async function requestUploadUrl(file: File): Promise<UploadUrlResponse> {
  const res = await fetch(`${getApiBaseUrl()}api/storage/uploads/request-url`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify({
      name: file.name,
      size: file.size,
      contentType: file.type || "application/octet-stream",
    }),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Failed to get upload URL");
  }

  return res.json();
}

export async function uploadToPresignedUrl(file: File, uploadURL: string): Promise<void> {
  const res = await fetch(uploadURL, {
    method: "PUT",
    body: file,
    headers: {
      "Content-Type": file.type || "application/octet-stream",
    },
  });

  if (!res.ok) {
    throw new Error("Failed to upload file to storage");
  }
}

export async function uploadToPresignedUrlWithProgress(
  file: File,
  uploadURL: string,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadURL);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new Error("Failed to upload file to storage"));
      }
    };
    xhr.onerror = () => reject(new Error("Failed to upload file to storage"));
    xhr.send(file);
  });
}

export async function verifyUpload(objectPath: string): Promise<{ verified: boolean; size: number; contentType: string }> {
  const res = await fetch(`${getApiBaseUrl()}api/storage/uploads/verify`, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify({ objectPath }),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Upload verification failed");
  }

  return res.json();
}

export function getObjectUrl(objectPath: string): string {
  return `${getApiBaseUrl()}api/storage${objectPath}`;
}

export function getAuthenticatedMediaUrl(url: string): string {
  // Only append the JWT token to our own internal proxy endpoint.
  // GCS pre-signed URLs (from resolveMediaUrls) are cryptographically bound
  // to their exact query string — appending &token= invalidates the signature
  // and causes GCS to return 403 Forbidden, breaking image/video display.
  if (!url.includes("/api/storage/objects/")) return url;
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}
