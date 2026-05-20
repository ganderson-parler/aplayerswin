import { Router, type IRouter } from "express";
import crypto from "crypto";
import { eq, desc, and, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import { webhookSubscriptions, webhookDeliveryLog } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error, generateId } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { dispatchEvent, isUrlAllowed } from "../services/webhook-dispatcher";
import { z } from "zod";

const router: IRouter = Router();

const VALID_EVENTS = [
  "member.joined",
  "member.left",
  "card.published",
  "card.deleted",
  "purchase.completed",
  "enrollment.created",
  "enrollment.completed",
  "comment.created",
  "stream.started",
  "stream.ended",
  "email.health.failing",
  "email.health.recovered",
] as const;

const createWebhookSchema = z.object({
  url: z.string().url(),
  events: z.array(z.enum(VALID_EVENTS)).min(1),
  maxFailures: z.number().int().min(1).max(100).optional(),
});

const updateWebhookSchema = z.object({
  url: z.string().url().optional(),
  events: z.array(z.enum(VALID_EVENTS)).min(1).optional(),
  isActive: z.boolean().optional(),
  maxFailures: z.number().int().min(1).max(100).optional(),
});

// GET /integrations/webhooks — list all webhook subscriptions
router.get("/integrations/webhooks", requireAuth, requireRole("admin"), async (req, res) => {
  const subs = await db
    .select()
    .from(webhookSubscriptions)
    .orderBy(desc(webhookSubscriptions.createdAt));

  return ok(res, subs.map((s) => ({
    ...s,
    signingSecret: undefined,
    createdAt: s.createdAt.toISOString(),
    lastDeliveryAt: s.lastDeliveryAt?.toISOString() || null,
  })));
});

// POST /integrations/webhooks — create a new webhook subscription
router.post("/integrations/webhooks", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createWebhookSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  if (!isUrlAllowed(parsed.data.url)) {
    return error(res, "URL not allowed: must be public HTTPS endpoint (no private/loopback addresses)", 400);
  }

  const id = generateId();
  const signingSecret = `whsec_${crypto.randomBytes(32).toString("hex")}`;

  const [sub] = await db.insert(webhookSubscriptions).values({
    id,
    url: parsed.data.url,
    events: parsed.data.events as string[],
    signingSecret,
    maxFailures: parsed.data.maxFailures || 10,
  }).returning();

  return ok(res, {
    ...sub,
    signingSecret,
    createdAt: sub.createdAt.toISOString(),
    lastDeliveryAt: null,
  }, 201);
});

// PATCH /integrations/webhooks/:id — update a webhook subscription
router.patch("/integrations/webhooks/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateWebhookSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Webhook not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.url !== undefined) {
    if (!isUrlAllowed(parsed.data.url)) {
      return error(res, "URL not allowed: must be public HTTPS endpoint (no private/loopback addresses)", 400);
    }
    updates.url = parsed.data.url;
  }
  if (parsed.data.events !== undefined) updates.events = parsed.data.events;
  if (parsed.data.isActive !== undefined) {
    updates.isActive = parsed.data.isActive;
    // Re-enabling resets the failure count
    if (parsed.data.isActive) updates.failureCount = 0;
  }
  if (parsed.data.maxFailures !== undefined) updates.maxFailures = parsed.data.maxFailures;

  const [updated] = await db
    .update(webhookSubscriptions)
    .set(updates)
    .where(eq(webhookSubscriptions.id, req.params.id))
    .returning();

  return ok(res, {
    ...updated,
    signingSecret: undefined,
    createdAt: updated.createdAt.toISOString(),
    lastDeliveryAt: updated.lastDeliveryAt?.toISOString() || null,
  });
});

// DELETE /integrations/webhooks/:id — soft-delete by deactivating
router.delete("/integrations/webhooks/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Webhook not found", 404);

  await db
    .update(webhookSubscriptions)
    .set({ isActive: false })
    .where(eq(webhookSubscriptions.id, req.params.id));

  return ok(res, { message: "Webhook deactivated" });
});

// POST /integrations/webhooks/:id/test — send a test webhook event
router.post("/integrations/webhooks/:id/test", requireAuth, requireRole("admin"), async (req, res) => {
  const [sub] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, req.params.id))
    .limit(1);

  if (!sub) return error(res, "Webhook not found", 404);

  // Fire a test event directly to this subscription's URL
  const timestamp = new Date().toISOString();
  const testPayload = JSON.stringify({
    event: "test",
    data: { message: "This is a test webhook delivery", timestamp },
    timestamp,
  });
  const signature = crypto.createHmac("sha256", sub.signingSecret).update(testPayload).digest("hex");

  const start = Date.now();
  let responseStatus: number | null = null;
  let responseBody: string | null = null;
  let success = false;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    const response = await fetch(sub.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": signature,
        "X-Webhook-Event": "test",
        "X-Webhook-Timestamp": timestamp,
        "User-Agent": "LionsNotSheep-Webhook/1.0",
      },
      body: testPayload,
      signal: controller.signal,
    });

    clearTimeout(timeout);
    responseStatus = response.status;
    responseBody = (await response.text()).slice(0, 1000);
    success = response.status >= 200 && response.status < 300;
  } catch (err: unknown) {
    responseStatus = 0;
    responseBody = err instanceof Error ? err.message : "Unknown error";
  }

  const durationMs = Date.now() - start;

  // Log the test delivery
  await db.insert(webhookDeliveryLog).values({
    subscriptionId: sub.id,
    event: "test",
    payload: { event: "test", data: { message: "Test delivery" }, timestamp },
    responseStatus,
    responseBody,
    durationMs,
    attempt: 1,
    success,
  });

  return ok(res, { success, responseStatus, responseBody, durationMs });
});

// GET /integrations/webhooks/:id/deliveries — delivery log for a subscription
router.get("/integrations/webhooks/:id/deliveries", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions: ReturnType<typeof eq>[] = [
    eq(webhookDeliveryLog.subscriptionId, req.params.id),
  ];
  if (cursor) conditions.push(lt(webhookDeliveryLog.createdAt, new Date(cursor)));

  const rows = await db
    .select()
    .from(webhookDeliveryLog)
    .where(and(...conditions))
    .orderBy(desc(webhookDeliveryLog.createdAt))
    .limit(limit + 1);

  const result = buildPaginatedResponse(
    rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    limit,
    (item) => item.createdAt
  );
  return res.json(result);
});

export default router;
