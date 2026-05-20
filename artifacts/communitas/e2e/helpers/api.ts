import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";

export const SMOKE_MEMBER = {
  email: "smoke-member@lionsnotsheep.test",
  password: "smoke!member!2026",
  username: "smoke_member",
} as const;

export const SMOKE_ADMIN = {
  email: "smoke-admin@lionsnotsheep.test",
  password: "smoke!admin!2026",
  username: "smoke_admin",
} as const;

export const SMOKE_DM_ID = "smoke_dm_admin_member";

export const apiBase = (): string => {
  const explicit = process.env.E2E_API_URL;
  if (explicit) return explicit.replace(/\/$/, "");
  // Default to the api-server's typical local port. CI sets E2E_API_URL.
  const port = process.env.API_PORT || "5000";
  const host = process.env.E2E_API_HOST || "127.0.0.1";
  return `http://${host}:${port}`;
};

export interface LoginResult {
  token: string;
  userId: number;
}

export async function loginViaApi(
  ctx: APIRequestContext,
  creds: { email: string; password: string },
): Promise<LoginResult> {
  const res = await ctx.post(`${apiBase()}/api/auth/login`, {
    data: { email: creds.email, password: creds.password },
  });
  if (!res.ok()) {
    throw new Error(`API login failed (${res.status()}): ${await res.text()}`);
  }
  const body = (await res.json()) as { token: string; user: { id: number } };
  if (!body?.token || !body?.user?.id) {
    throw new Error(`API login returned unexpected shape: ${JSON.stringify(body)}`);
  }
  return { token: body.token, userId: body.user.id };
}

interface ApiCtx {
  ctx: APIRequestContext;
  token: string;
}

async function jsonFetch(
  { ctx, token }: ApiCtx,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  const url = `${apiBase()}/api${path}`;
  const opts = {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    data: body ? JSON.stringify(body) : undefined,
  };
  const res =
    method === "GET" ? await ctx.get(url, { headers: opts.headers })
    : method === "POST" ? await ctx.post(url, opts)
    : method === "PATCH" ? await ctx.patch(url, opts)
    : await ctx.delete(url, { headers: opts.headers });
  if (!res.ok()) {
    throw new Error(`${method} ${path} failed (${res.status()}): ${await res.text()}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Resolve the smoke admin's userId from the seeded DM's participants. */
export async function getSmokeAdminUserId(api: ApiCtx, selfUserId: number): Promise<number> {
  const json = await jsonFetch(api, "GET", `/messaging/conversations/${SMOKE_DM_ID}`);
  const data = json?.data ?? json;
  const participants = (data?.participants || []) as Array<{ userId: number }>;
  const other = participants.find((p) => p.userId !== selfUserId);
  if (!other) throw new Error("Could not find admin participant in seeded DM");
  return other.userId;
}

/** Idempotently ensure a second group conversation exists between member + admin
 *  so the "forward to another conversation" test has a destination. Returns its id. */
export async function ensureForwardTargetConversation(api: ApiCtx, adminUserId: number): Promise<string> {
  const list = await jsonFetch(api, "GET", "/messaging/conversations");
  const items = (list?.data || []) as Array<{ id: string; type: string; name: string | null }>;
  const existing = items.find((c) => c.type === "group" && c.name === "E2E Forward Target");
  if (existing) return existing.id;
  const created = await jsonFetch(api, "POST", "/messaging/conversations", {
    type: "group",
    name: "E2E Forward Target",
    participantIds: [adminUserId],
  });
  const id = created?.data?.id ?? created?.id;
  if (!id) throw new Error(`Created conversation has no id: ${JSON.stringify(created)}`);
  return id;
}

export async function newApiContext(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: apiBase() });
}

export type { ApiCtx };
export { jsonFetch };
