import { Router, type IRouter } from "express";
import crypto from "crypto";
import { eq, desc, and, lt, isNull, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { inboundApiKeys, inboundEvents, users } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { z } from "zod";
import bcrypt from "bcrypt";

const router: IRouter = Router();

// --- API Key Management (Admin) ---

// GET /admin/inbound/keys — list API keys (never expose hash)
router.get("/admin/inbound/keys", requireAuth, requireRole("admin"), async (_req, res) => {
  const keys = await db
    .select({
      id: inboundApiKeys.id,
      label: inboundApiKeys.label,
      keyPrefix: inboundApiKeys.keyPrefix,
      lastUsedAt: inboundApiKeys.lastUsedAt,
      expiresAt: inboundApiKeys.expiresAt,
      revokedAt: inboundApiKeys.revokedAt,
      createdAt: inboundApiKeys.createdAt,
    })
    .from(inboundApiKeys)
    .orderBy(desc(inboundApiKeys.createdAt));

  return ok(res, keys.map((k) => ({
    ...k,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt?.toISOString() || null,
    expiresAt: k.expiresAt?.toISOString() || null,
    revokedAt: k.revokedAt?.toISOString() || null,
  })));
});

const createKeySchema = z.object({
  label: z.string().min(1).max(100),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

// POST /admin/inbound/keys — generate a new API key (raw key returned once)
router.post("/admin/inbound/keys", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createKeySchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  // Generate key: cmai_ prefix + 64 hex chars
  const rawKey = `cmai_${crypto.randomBytes(32).toString("hex")}`;
  const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
  const keyPrefix = rawKey.slice(0, 13); // "cmai_" + 8 hex chars

  const expiresAt = parsed.data.expiresInDays
    ? new Date(Date.now() + parsed.data.expiresInDays * 86400000)
    : null;

  const [key] = await db.insert(inboundApiKeys).values({
    label: parsed.data.label,
    keyHash,
    keyPrefix,
    expiresAt,
  }).returning();

  // Return raw key ONCE — it cannot be retrieved again
  return ok(res, {
    id: key.id,
    label: key.label,
    keyPrefix,
    rawKey,
    expiresAt: expiresAt?.toISOString() || null,
    createdAt: key.createdAt.toISOString(),
  }, 201);
});

// DELETE /admin/inbound/keys/:id — revoke an API key
router.delete("/admin/inbound/keys/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return error(res, "Invalid key ID", 400);

  const [existing] = await db
    .select()
    .from(inboundApiKeys)
    .where(eq(inboundApiKeys.id, id))
    .limit(1);

  if (!existing) return error(res, "API key not found", 404);

  await db
    .update(inboundApiKeys)
    .set({ revokedAt: new Date() })
    .where(eq(inboundApiKeys.id, id));

  return ok(res, { message: "API key revoked" });
});

// GET /admin/inbound/events — list recent inbound events
router.get("/admin/inbound/events", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions: ReturnType<typeof eq>[] = [];
  if (cursor) conditions.push(lt(inboundEvents.createdAt, new Date(cursor)));

  const rows = await db
    .select()
    .from(inboundEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(inboundEvents.createdAt))
    .limit(limit + 1);

  const result = buildPaginatedResponse(
    rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      processedAt: r.processedAt?.toISOString() || null,
    })),
    limit,
    (item) => item.createdAt
  );
  return res.json(result);
});

// GET /admin/inbound/stats — event counts by status
router.get("/admin/inbound/stats", requireAuth, requireRole("admin"), async (_req, res) => {
  const stats = await db
    .select({
      status: inboundEvents.status,
      count: sql<number>`count(*)::int`,
    })
    .from(inboundEvents)
    .groupBy(inboundEvents.status);

  const result: Record<string, number> = {};
  for (const s of stats) {
    result[s.status] = s.count;
  }

  return ok(res, result);
});

// --- Inbound Event Processing ---

const VALID_EVENT_TYPES = [
  "account.created",
  "subscription.started",
  "subscription.cancelled",
  "subscription.past_due",
  "subscription.payment_recovered",
  "subscription.upgraded",
  "subscription.downgraded",
] as const;

// Per-event payload schemas for strict validation
const accountCreatedPayload = z.object({
  email: z.string().email(),
  name: z.string().optional(),
});

const subscriptionPayload = z.object({
  userId: z.union([z.string(), z.number()]).optional(),
  email: z.string().email().optional(),
  planId: z.string().optional(),
});

const inboundEventSchema = z.object({
  eventType: z.enum(VALID_EVENT_TYPES),
  externalId: z.string().max(255).optional(),
  payload: z.record(z.unknown()),
});

// Validate API key from X-API-Key header
async function validateApiKey(apiKey: string): Promise<{ id: number } | null> {
  const keyHash = crypto.createHash("sha256").update(apiKey).digest("hex");

  const [key] = await db
    .select({ id: inboundApiKeys.id, expiresAt: inboundApiKeys.expiresAt, revokedAt: inboundApiKeys.revokedAt })
    .from(inboundApiKeys)
    .where(and(eq(inboundApiKeys.keyHash, keyHash), isNull(inboundApiKeys.revokedAt)))
    .limit(1);

  if (!key) return null;

  // Check expiration
  if (key.expiresAt && key.expiresAt < new Date()) return null;

  // Update last used timestamp
  await db.update(inboundApiKeys).set({ lastUsedAt: new Date() }).where(eq(inboundApiKeys.id, key.id));

  return { id: key.id };
}

// Process individual event types
async function processEvent(
  eventType: string,
  payload: Record<string, unknown>
): Promise<{ success: boolean; message: string }> {
  switch (eventType) {
    case "account.created": {
      const parsedPayload = accountCreatedPayload.safeParse(payload);
      if (!parsedPayload.success) return { success: false, message: "Invalid payload: email is required and must be valid" };
      const { email, name } = parsedPayload.data;

      // Create user with temporary password — NEVER expose it in the response
      const tempPassword = crypto.randomBytes(16).toString("hex");
      const hashedPassword = await bcrypt.hash(tempPassword, 12);

      try {
        await db.insert(users).values({
          email,
          username: name || email.split("@")[0],
          displayName: name || email.split("@")[0],
          passwordHash: hashedPassword,
          role: "member",
        });
      } catch {
        return { success: false, message: "User creation failed (may already exist)" };
      }

      return { success: true, message: "Account created" };
    }

    case "subscription.started":
    case "subscription.cancelled":
    case "subscription.past_due":
    case "subscription.payment_recovered":
    case "subscription.upgraded":
    case "subscription.downgraded": {
      // Log the subscription lifecycle event — actual entitlement sync would go here
      return { success: true, message: `Subscription event ${eventType} processed` };
    }

    default:
      return { success: false, message: `Unknown event type: ${eventType}` };
  }
}

// POST /inbound/events — process an inbound lifecycle event
router.post("/inbound/events", async (req, res) => {
  const apiKey = req.headers["x-api-key"] as string;
  if (!apiKey) return error(res, "Missing X-API-Key header", 401);

  const validKey = await validateApiKey(apiKey);
  if (!validKey) return error(res, "Invalid or expired API key", 401);

  const parsed = inboundEventSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  // Insert with idempotency guard: try insert, catch unique violation on externalId
  let event;
  if (parsed.data.externalId) {
    // Check-then-insert with unique externalId constraint
    const [existing] = await db
      .select({ id: inboundEvents.id, status: inboundEvents.status })
      .from(inboundEvents)
      .where(eq(inboundEvents.externalId, parsed.data.externalId))
      .limit(1);

    if (existing) {
      return ok(res, { status: "skipped", message: "Duplicate externalId", eventId: existing.id });
    }

    try {
      const [inserted] = await db.insert(inboundEvents).values({
        apiKeyId: validKey.id,
        eventType: parsed.data.eventType,
        externalId: parsed.data.externalId,
        payload: parsed.data.payload,
      }).returning();
      event = inserted;
    } catch (err: unknown) {
      // Handle race condition: if another concurrent request inserted the same externalId
      const message = err instanceof Error ? err.message : "";
      if (message.includes("unique") || message.includes("duplicate")) {
        const [dup] = await db
          .select({ id: inboundEvents.id })
          .from(inboundEvents)
          .where(eq(inboundEvents.externalId, parsed.data.externalId!))
          .limit(1);
        return ok(res, { status: "skipped", message: "Duplicate externalId", eventId: dup?.id });
      }
      throw err;
    }
  } else {
    const [inserted] = await db.insert(inboundEvents).values({
      apiKeyId: validKey.id,
      eventType: parsed.data.eventType,
      externalId: null,
      payload: parsed.data.payload,
    }).returning();
    event = inserted;
  }

  // Process the event
  try {
    const result = await processEvent(parsed.data.eventType, parsed.data.payload as Record<string, unknown>);

    await db
      .update(inboundEvents)
      .set({
        status: result.success ? "processed" : "failed",
        errorMessage: result.success ? null : result.message,
        processedAt: new Date(),
      })
      .where(eq(inboundEvents.id, event.id));

    return ok(res, {
      eventId: event.id,
      status: result.success ? "processed" : "failed",
      message: result.message,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Processing failed";

    await db
      .update(inboundEvents)
      .set({ status: "failed", errorMessage: message, processedAt: new Date() })
      .where(eq(inboundEvents.id, event.id));

    return error(res, message, 500);
  }
});

export default router;
