/**
 * End-to-end coverage for the admin-managed content filter word list
 * (task #210). The flow exercised here is the contract a reviewer or a
 * real admin would walk through:
 *
 *   1. Admin adds a unique test word.
 *   2. Adding the same word again returns 409 (DB-level dedupe).
 *   3. With the word in the list, a member's profile update containing
 *      that word is rejected with 422 (the cache picks the new entry up
 *      after invalidation).
 *   4. Admin deletes the word.
 *   5. The same profile update now succeeds, proving the cache rebuilt
 *      after the delete.
 *
 * The test talks to the API directly — no browser navigation needed for
 * what is fundamentally a server contract. It assumes the api-server
 * workflow is running and the smoke fixtures have been seeded.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";
import {
  SMOKE_ADMIN,
  SMOKE_MEMBER,
  SMOKE_DM_ID,
  apiBase,
  newApiContext,
} from "./helpers/api";

/**
 * Local login wrapper. The shared `loginViaApi` helper assumes an
 * unwrapped `{token, user}` shape, but the API actually returns
 * `{data: {token, user}}`. Avoid touching the shared helper so the
 * existing chat suite is unaffected.
 */
async function login(ctx: APIRequestContext, creds: { email: string; password: string }): Promise<string> {
  const res = await ctx.post(`${apiBase()}/api/auth/login`, { data: creds });
  if (!res.ok()) throw new Error(`Login failed (${res.status()}): ${await res.text()}`);
  const body = await res.json();
  const token = body?.data?.token ?? body?.token;
  if (!token) throw new Error(`Login response had no token: ${JSON.stringify(body)}`);
  return token;
}

// Use a purely alphabetic, very unlikely-to-collide word. The content filter's
// leetspeak normalizer rewrites digits in input text (5→s, 1→i, etc.) but not
// in stored entries, so a test word containing digits would never match. See
// follow-up #212 (normalize stored words) for the long-term fix.
function randomAlpha(n: number): string {
  const a = "abcdefghijklmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}
const TEST_WORD = `zfilter${randomAlpha(10)}`;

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

test.describe("admin content-filter word list", () => {
  test("add → duplicate → enforce on bio → delete → re-allow", async () => {
    const ctx = await newApiContext();

    const adminToken = await login(ctx, SMOKE_ADMIN);
    const memberToken = await login(ctx, SMOKE_MEMBER);
    const admin: TokenCtx = { ctx, token: adminToken };
    const member: TokenCtx = { ctx, token: memberToken };

    // 1. Add the word
    const addRes = await rawFetch(admin, "POST", "/admin/content-filter/words", { word: TEST_WORD });
    expect(addRes.status()).toBe(201);
    const added = await addRes.json();
    const addedId: number = added?.data?.id ?? added?.id;
    expect(typeof addedId).toBe("number");

    try {
      // 2. Duplicate add → 409
      const dupRes = await rawFetch(admin, "POST", "/admin/content-filter/words", { word: TEST_WORD });
      expect(dupRes.status()).toBe(409);

      // 3. Member bio containing the word is rejected, and the response
      //    echoes the matched term so client surfaces (CreatePostForm,
      //    ProfileEditor, etc.) can show "your post can't include X".
      const bioBlocked = await rawFetch(member, "PATCH", "/users/me/profile", {
        bio: `Hello world ${TEST_WORD} more text`,
      });
      expect(bioBlocked.status()).toBe(422);
      const blockedBody = await bioBlocked.json();
      expect(blockedBody.blockedWord).toBe(TEST_WORD);

      // 3b. Same enforcement on the messaging post path — exercises the
      //     other primary user-content surface so we cover both the
      //     "post" and "DM" classes of UGC the App Reviewer tests.
      const dmBlocked = await rawFetch(
        member,
        "POST",
        `/messaging/conversations/${SMOKE_DM_ID}/messages`,
        { content: `hey ${TEST_WORD} there` },
      );
      expect(dmBlocked.status()).toBe(422);
      const dmBody = await dmBlocked.json();
      expect(dmBody.blockedWord).toBe(TEST_WORD);
    } finally {
      // 4. Delete the word (in a finally so we don't pollute the DB on
      //    a mid-test failure)
      const delRes = await rawFetch(admin, "DELETE", `/admin/content-filter/words/${addedId}`);
      expect(delRes.status()).toBe(200);
    }

    // 5. With the word gone, the same bio update succeeds
    const bioOk = await rawFetch(member, "PATCH", "/users/me/profile", {
      bio: `Hello world ${TEST_WORD} more text`,
    });
    expect(bioOk.status()).toBe(200);

    await ctx.dispose();
  });
});
