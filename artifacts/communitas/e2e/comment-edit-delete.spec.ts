/**
 * E2E coverage for task #214 — comment author edit/delete + word-filter
 * enforcement on edits + admin override delete + soft-delete preserves
 * reply threading.
 *
 * The test goes API-only because the server contract is the meaningful
 * unit here — the UI layer is exercised by the existing chat / safety
 * specs and a dedicated browser run for this surface adds little signal
 * over what the contract test gives us.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";
import {
  SMOKE_ADMIN,
  SMOKE_MEMBER,
  apiBase,
  newApiContext,
} from "./helpers/api";

const SMOKE_LESSON_ID = "smoke_lesson_1";

async function login(ctx: APIRequestContext, creds: { email: string; password: string }): Promise<string> {
  const res = await ctx.post(`${apiBase()}/api/auth/login`, { data: creds });
  if (!res.ok()) throw new Error(`Login failed (${res.status()}): ${await res.text()}`);
  const body = await res.json();
  const token = body?.data?.token ?? body?.token;
  if (!token) throw new Error(`Login response had no token: ${JSON.stringify(body)}`);
  return token;
}

interface TokenCtx {
  ctx: APIRequestContext;
  token: string;
}

async function rawFetch(
  { ctx, token }: TokenCtx,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  const url = `${apiBase()}/api${path}`;
  const init = {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    data: body ? JSON.stringify(body) : undefined,
  };
  switch (method) {
    case "GET":    return ctx.get(url, { headers: init.headers });
    case "POST":   return ctx.post(url, init);
    case "PATCH":  return ctx.patch(url, init);
    case "DELETE": return ctx.delete(url, { headers: init.headers });
  }
}

async function jsonOrThrow(res: Awaited<ReturnType<typeof rawFetch>>) {
  if (!res.ok()) throw new Error(`Request failed (${res.status()}): ${await res.text()}`);
  return res.json();
}

// Picked at random per run so multiple test invocations against the same
// DB don't collide. Pure-alphabetic per the leetspeak normalizer notes
// in the admin-content-filter spec.
function randomAlpha(n: number): string {
  const a = "abcdefghijklmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}
const TEST_BAD_WORD = `zedit${randomAlpha(10)}`;

test.describe("feed comments — edit + delete", () => {
  test("edit own comment, blocked-word edit returns 422, soft-delete keeps replies", async () => {
    const ctx = await newApiContext();
    let memberToken: string;
    let adminToken: string;
    try {
      [memberToken, adminToken] = await Promise.all([
        login(ctx, SMOKE_MEMBER),
        login(ctx, SMOKE_ADMIN),
      ]);
      const member: TokenCtx = { ctx, token: memberToken };
      const admin: TokenCtx = { ctx, token: adminToken };

      // Add a known-bad word so we can exercise the edit-time content
      // filter without disturbing the bundled JSON seed.
      const addRes = await rawFetch(admin, "POST", "/admin/content-filter/words", { word: TEST_BAD_WORD });
      const addBody = await jsonOrThrow(addRes);
      const addedId: number = addBody?.data?.id ?? addBody?.id;
      if (!addedId) throw new Error(`Could not parse added word id: ${JSON.stringify(addBody)}`);

      let parentId: number | null = null;
      let replyId: number | null = null;
      try {
        // 1. Member posts an original comment.
        const create1 = await rawFetch(
          member, "POST", `/feed/cards/${SMOKE_LESSON_ID}/comments`,
          { content: "original body" },
        );
        const created1 = await jsonOrThrow(create1);
        const parent = created1?.data ?? created1;
        parentId = parent.id as number;
        expect(parentId).toBeTruthy();

        // 2. Member edits within the 15-min window — should succeed and
        //    the response should expose updatedAt for the "edited" tag.
        const edit1 = await rawFetch(
          member, "PATCH", `/feed/cards/${SMOKE_LESSON_ID}/comments/${parentId}`,
          { content: "edited body" },
        );
        const edited = await jsonOrThrow(edit1);
        const editedRow = edited?.data ?? edited;
        expect(editedRow.content).toBe("edited body");
        expect(editedRow.updatedAt).toBeTruthy();

        // 3. Editing in a blocked term must be rejected with the same
        //    422 + blockedWord contract the create path returns.
        const edit2 = await rawFetch(
          member, "PATCH", `/feed/cards/${SMOKE_LESSON_ID}/comments/${parentId}`,
          { content: `try ${TEST_BAD_WORD} again` },
        );
        expect(edit2.status()).toBe(422);
        const blockedBody = await edit2.json();
        expect(blockedBody.blockedWord).toBe(TEST_BAD_WORD);

        // 4. Add a reply to the parent so we can prove the soft-delete
        //    keeps the thread intact.
        const create2 = await rawFetch(
          member, "POST", `/feed/cards/${SMOKE_LESSON_ID}/comments`,
          { content: "a reply", parentCommentId: parentId },
        );
        const replyCreated = await jsonOrThrow(create2);
        const reply = replyCreated?.data ?? replyCreated;
        replyId = reply.id as number;
        expect(replyId).toBeTruthy();

        // 5. Member deletes their own parent comment.
        const del1 = await rawFetch(
          member, "DELETE", `/feed/cards/${SMOKE_LESSON_ID}/comments/${parentId}`,
        );
        expect(del1.status()).toBe(200);

        // 6. GET comments: parent row is still there, marked deleted with
        //    the placeholder body; reply row is also still visible.
        const listRes = await rawFetch(
          member, "GET", `/feed/cards/${SMOKE_LESSON_ID}/comments?limit=50`,
        );
        const list = await jsonOrThrow(listRes);
        const items: Array<{ id: number; content: string; isDeleted?: boolean }> = list?.data ?? [];
        const parentRow = items.find((c) => c.id === parentId);
        const replyRow = items.find((c) => c.id === replyId);
        expect(parentRow).toBeTruthy();
        expect(parentRow!.isDeleted).toBe(true);
        expect(parentRow!.content).toBe("[Comment deleted]");
        expect(replyRow).toBeTruthy();
        expect(replyRow!.isDeleted).not.toBe(true);

        // 7. Re-deleting a soft-deleted comment is a 410 (gone).
        const delAgain = await rawFetch(
          member, "DELETE", `/feed/cards/${SMOKE_LESSON_ID}/comments/${parentId}`,
        );
        expect(delAgain.status()).toBe(410);

        // 8. Admin can delete the reply (other user's comment) via the
        //    same endpoint — admin override.
        const adminDel = await rawFetch(
          admin, "DELETE", `/feed/cards/${SMOKE_LESSON_ID}/comments/${replyId}`,
        );
        expect(adminDel.status()).toBe(200);
      } finally {
        // Best-effort cleanup of the blocked word so we don't leak
        // fixtures across runs.
        await rawFetch(admin, "DELETE", `/admin/content-filter/words/${addedId}`);
      }
    } finally {
      await ctx.dispose();
    }
  });
});
