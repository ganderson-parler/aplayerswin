import type { Page } from "@playwright/test";

/** Stub the storage upload pipeline so file/voice tests don't depend on
 *  real object storage being configured (S3/GCS) in the test environment.
 *
 *  Intercepts:
 *    POST /api/storage/uploads/request-url → returns a fake presigned URL
 *    PUT  https://e2e-fake-storage.invalid/<path> → 200 OK
 *    POST /api/storage/uploads/verify → returns verified=true
 *
 *  The api-server still inserts the message row referencing the returned
 *  objectPath, so the chat UI renders the file/voice card as expected. */
export async function stubStorageUploads(page: Page): Promise<void> {
  await page.route(/\/api\/storage\/uploads\/request-url(\?|$)/, async (route, request) => {
    const body = request.postDataJSON() as { name: string; size: number; contentType: string };
    const objectPath = `uploads/e2e/${Date.now()}-${(body?.name || "file").replace(/[^a-z0-9_.-]/gi, "_")}`;
    const uploadURL = `https://e2e-fake-storage.invalid/${objectPath}`;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        uploadURL,
        objectPath,
        metadata: {
          name: body?.name,
          size: body?.size,
          contentType: body?.contentType,
        },
      }),
    });
  });

  await page.route("https://e2e-fake-storage.invalid/**", async (route) => {
    await route.fulfill({ status: 200, body: "" });
  });

  await page.route(/\/api\/storage\/uploads\/verify(\?|$)/, async (route, request) => {
    const body = request.postDataJSON() as { objectPath: string };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        verified: true,
        size: 1024,
        contentType: body?.objectPath?.endsWith(".pdf") ? "application/pdf" : "audio/webm",
      }),
    });
  });
}
