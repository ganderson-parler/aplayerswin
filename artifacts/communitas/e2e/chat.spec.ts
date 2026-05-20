/**
 * End-to-end coverage for the chat features added in task #161:
 *   - send / edit / delete a text message
 *   - reply with quote
 *   - pin / unpin and verify pinned rail
 *   - forward to another conversation
 *   - @mention triggers a notification
 *   - PDF upload renders as a file card
 *   - voice note records, sends, and plays back
 *   - emoji picker inserts into composer
 *
 * The tests authenticate the smoke fixtures (`smoke-member@lionsnotsheep.test`)
 * via the API, inject the bearer into localStorage, and drive the messages
 * page in a real browser. Object-storage uploads are stubbed (see
 * `helpers/upload-mocks.ts`) so the suite does not require S3/GCS to be
 * configured in the test environment.
 */
import { test, expect, type Page } from "@playwright/test";
import {
  SMOKE_MEMBER,
  SMOKE_ADMIN,
  SMOKE_DM_ID,
  ensureForwardTargetConversation,
  getSmokeAdminUserId,
  loginViaApi,
  newApiContext,
  jsonFetch,
  type ApiCtx,
} from "./helpers/api";
import { loginAs } from "./helpers/auth";
import { stubStorageUploads } from "./helpers/upload-mocks";

let memberApi: ApiCtx;
let memberUserId: number;
let adminUserId: number;
let forwardConvId: string;

test.beforeAll(async () => {
  const ctx = await newApiContext();
  const { token, userId } = await loginViaApi(ctx, SMOKE_MEMBER);
  memberApi = { ctx, token };
  memberUserId = userId;
  adminUserId = await getSmokeAdminUserId(memberApi, memberUserId);
  forwardConvId = await ensureForwardTargetConversation(memberApi, adminUserId);
});

test.afterAll(async () => {
  await memberApi.ctx.dispose();
});

async function openSmokeDm(page: Page) {
  await page.goto("/messages");
  // ConversationList renders rows by participant name. Search to guarantee
  // the seeded thread is visible even on an account with many threads.
  const search = page.getByPlaceholder(/Search conversations/i);
  await search.fill("Smoke Admin");
  const row = page.getByText("Smoke Admin", { exact: false }).first();
  await row.waitFor({ state: "visible" });
  await row.click();
  await expect(page.getByPlaceholder("Type a message...")).toBeVisible();
}

async function sendText(page: Page, body: string) {
  const composer = page.getByPlaceholder("Type a message...");
  await composer.click();
  await composer.fill(body);
  await page.getByTestId("send-message").click();
  await expect(page.getByText(body, { exact: false }).last()).toBeVisible();
}

/** Hover the latest message bubble we sent to reveal its action menu, then
 *  click the menu trigger for the message containing `body`. */
async function openActionsForMyMessage(page: Page, body: string) {
  const bubble = page
    .locator('[data-message-id]')
    .filter({ hasText: body })
    .last();
  await bubble.hover();
  await bubble.locator('[data-testid="message-action-trigger"]').click();
}

test.describe("chat — text messages", () => {
  test("send, edit, and delete a text message", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    const original = `e2e-text-${Date.now()}`;
    await sendText(page, original);

    // Edit
    await openActionsForMyMessage(page, original);
    await page.getByRole("menuitem", { name: /Edit/i }).click();
    const edited = `${original}-edited`;
    const editArea = page.locator('textarea').last();
    await editArea.fill(edited);
    await page.getByRole("button", { name: /Save edit/i }).click();
    await expect(page.getByText(edited, { exact: false })).toBeVisible();
    await expect(page.getByText(/\(edited\)/i).last()).toBeVisible();

    // Delete
    await openActionsForMyMessage(page, edited);
    await page.getByRole("menuitem", { name: /Delete/i }).click();
    await expect(page.getByText(/This message was deleted/i).last()).toBeVisible();
  });
});

test.describe("chat — reply with quote", () => {
  test("replies render the quoted preview above the new bubble", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    const target = `e2e-target-${Date.now()}`;
    await sendText(page, target);

    await openActionsForMyMessage(page, target);
    await page.getByRole("menuitem", { name: /^Reply$/i }).click();

    // Reply preview chip appears in the composer
    await expect(page.getByText(/Replying to/i)).toBeVisible();

    const reply = `e2e-reply-${Date.now()}`;
    await page.getByPlaceholder("Type a message...").fill(reply);
    await page.getByTestId("send-message").click();

    const replyBubble = page
      .locator('[data-message-id]')
      .filter({ hasText: reply })
      .last();
    await expect(replyBubble).toBeVisible();
    // The quoted preview button inside the reply bubble must show the original.
    await expect(replyBubble.getByText(target, { exact: false })).toBeVisible();
  });
});

test.describe("chat — pin / unpin", () => {
  test("pinning a message surfaces it in the pinned rail; unpinning removes it", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    const body = `e2e-pin-${Date.now()}`;
    await sendText(page, body);

    await openActionsForMyMessage(page, body);
    await page.getByRole("menuitem", { name: /^Pin$/i }).click();

    // Pinned rail mounts at the top of the chat once any message is pinned.
    const rail = page.getByTestId("pinned-rail");
    await expect(rail).toBeVisible();
    await expect(rail.getByText(body, { exact: false })).toBeVisible();

    // Unpin via the action menu.
    await openActionsForMyMessage(page, body);
    await page.getByRole("menuitem", { name: /Unpin/i }).click();

    // After unpin the rail should either disappear (no other pins) or no
    // longer contain this message's preview.
    await expect(async () => {
      const visible = await rail.isVisible();
      if (!visible) return;
      await expect(rail.getByText(body, { exact: false })).toHaveCount(0);
    }).toPass();
  });
});

test.describe("chat — forward to another conversation", () => {
  test("forwarding posts the message into the chosen conversation", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    const body = `e2e-forward-${Date.now()}`;
    await sendText(page, body);

    await openActionsForMyMessage(page, body);
    await page.getByRole("menuitem", { name: /Forward/i }).click();

    // The Forward dialog opens. Pick the seeded "E2E Forward Target" group.
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByText("E2E Forward Target").click();
    await dialog.getByRole("button", { name: /^Send to/i }).click();

    // Verify via the API that the forwarded message landed in the target conv.
    const json = await jsonFetch(
      memberApi,
      "GET",
      `/messaging/conversations/${forwardConvId}/messages?limit=10`,
    );
    const items = (json?.data || []) as Array<{ content: string | null }>;
    const found = items.some((m) => (m.content || "").includes(body));
    expect(found).toBeTruthy();
  });
});

test.describe("chat — @mentions", () => {
  test("an @mention to the admin shows up styled and increments their unread count", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    // Snapshot admin's unread count before sending.
    const adminCtx = await newApiContext();
    const adminLogin = await loginViaApi(adminCtx, SMOKE_ADMIN);
    const adminApi: ApiCtx = { ctx: adminCtx, token: adminLogin.token };
    try {
      // Mark the conversation read first so we have a clean baseline.
      await jsonFetch(adminApi, "POST", `/messaging/conversations/${SMOKE_DM_ID}/read`);
      const before = await jsonFetch(adminApi, "GET", "/messaging/unread-count");
      const beforeCount = Number(
        before?.data?.unreadCount ?? before?.unreadCount ?? 0,
      );

      const body = `Heads up @${SMOKE_ADMIN.username} e2e-mention-${Date.now()}`;
      await sendText(page, body);

      // The mention should render as a primary-colored span in the bubble.
      const mentionSpan = page
        .locator('[data-message-id]')
        .filter({ hasText: body })
        .last()
        .locator(`span.text-primary:has-text("@${SMOKE_ADMIN.username}")`);
      await expect(mentionSpan).toBeVisible();

      // Allow WS notification fanout to settle, then re-read the unread count.
      await page.waitForTimeout(750);
      const after = await jsonFetch(adminApi, "GET", "/messaging/unread-count");
      const afterCount = Number(
        after?.data?.unreadCount ?? after?.unreadCount ?? 0,
      );
      expect(afterCount).toBeGreaterThan(beforeCount);
    } finally {
      await adminCtx.dispose();
    }
  });
});

test.describe("chat — file upload", () => {
  test("uploading a PDF renders as a file card", async ({ page }) => {
    await stubStorageUploads(page);
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    // Minimal but valid PDF byte sequence — enough for the API's
    // file-classifier and the FileCard renderer to treat it as a PDF.
    const pdfBytes = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
        "2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\n" +
        "trailer<</Root 1 0 R>>\n%%EOF",
      "utf8",
    );

    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /Attach file/i }).click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: "e2e-doc.pdf",
      mimeType: "application/pdf",
      buffer: pdfBytes,
    });

    // Composer preview shows the file name. Send it.
    await expect(page.getByText("e2e-doc.pdf").first()).toBeVisible();
    await page.getByTestId("send-message").click();

    // The FileCard rendering uses the file name in a download anchor / label.
    const fileCard = page
      .locator('[data-message-id]')
      .filter({ hasText: "e2e-doc.pdf" })
      .last();
    await expect(fileCard).toBeVisible();
  });
});

test.describe("chat — voice notes", () => {
  test("record, preview, send, and play back a voice note", async ({ page }) => {
    await stubStorageUploads(page);
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    // Composer must be empty + no attachment for the mic button to render.
    await page.getByTestId("voice-record-trigger").click();

    // Recording phase: a Stop button appears. Wait past the 500ms minimum
    // before stopping so the recorder accepts the action.
    const stopBtn = page.getByTestId("voice-stop");
    await expect(stopBtn).toBeVisible();
    await page.waitForTimeout(900);
    await stopBtn.click();

    // Preview phase: play / re-record / send all become visible.
    await expect(page.getByTestId("voice-preview-play")).toBeVisible();
    await expect(page.getByTestId("voice-rerecord")).toBeVisible();
    const sendBtn = page.getByRole("button", { name: /Send voice message/i });
    await expect(sendBtn).toBeVisible();

    // Send the captured clip.
    await sendBtn.click();

    // Voice player mounts inside a message bubble and exposes a play button.
    const player = page
      .locator('[data-message-id]')
      .last()
      .locator('button[aria-label*="Play" i], button[aria-label*="Pause" i]');
    await expect(player).toBeVisible({ timeout: 15_000 });
  });
});

test.describe("chat — emoji picker", () => {
  test("selecting an emoji inserts it into the composer", async ({ page }) => {
    await loginAs(page, SMOKE_MEMBER);
    await openSmokeDm(page);

    const composer = page.getByPlaceholder("Type a message...");
    await composer.click();
    await composer.fill("hello ");

    await page.getByTestId("emoji-trigger").click();
    // emoji-mart lazy-loads inside a Suspense; wait for its search box.
    const search = page.getByRole("searchbox");
    await search.waitFor({ state: "visible" });
    await search.fill("smile");
    // emoji-mart selects the first match on Enter — deterministic and
    // resilient to internal grid layout changes.
    await search.press("Enter");

    // The composer text should now be longer (an emoji codepoint was inserted).
    const value = await composer.inputValue();
    expect(value.length).toBeGreaterThan("hello ".length);
    expect(value.startsWith("hello ")).toBeTruthy();
  });
});
