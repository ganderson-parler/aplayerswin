import crypto from "crypto";
import { db } from "@workspace/db";
import { webhookSubscriptions, webhookDeliveryLog } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";
import { sql } from "drizzle-orm";

// All platform events that can trigger outbound webhooks
export type WebhookEventType =
  | "member.joined"
  | "member.left"
  | "card.published"
  | "card.deleted"
  | "purchase.completed"
  | "enrollment.created"
  | "enrollment.completed"
  | "comment.created"
  | "stream.started"
  | "stream.ended"
  | "email.health.failing"
  | "email.health.recovered";

const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 5000;

// SSRF guard: block private/loopback/link-local IPs and non-HTTPS in production
export function isUrlAllowed(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    if (process.env.NODE_ENV === "production" && url.protocol !== "https:") return false;
    const hostname = url.hostname.toLowerCase();
    const blocked = [
      "localhost",
      "127.0.0.1",
      "0.0.0.0",
      "::1",
      "[::1]",
      "metadata.google.internal",
      "169.254.169.254",
    ];
    if (blocked.includes(hostname)) return false;
    if (hostname.startsWith("10.") || hostname.startsWith("192.168.")) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

// Sign the payload body with HMAC SHA-256
function signPayload(body: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

// Deliver a single webhook to one subscription with retry logic
async function deliverWebhook(
  subscriptionId: string,
  url: string,
  signingSecret: string,
  event: WebhookEventType,
  data: Record<string, unknown>
): Promise<void> {
  const timestamp = new Date().toISOString();
  const payload = JSON.stringify({ event, data, timestamp });
  const signature = signPayload(payload, signingSecret);

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const start = Date.now();
    let responseStatus: number | null = null;
    let responseBody: string | null = null;
    let success = false;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Signature": signature,
          "X-Webhook-Event": event,
          "X-Webhook-Timestamp": timestamp,
          "User-Agent": "LionsNotSheep-Webhook/1.0",
        },
        body: payload,
        signal: controller.signal,
      });

      clearTimeout(timeout);
      responseStatus = res.status;
      responseBody = (await res.text()).slice(0, 1000);
      success = res.status >= 200 && res.status < 300;
    } catch (err: unknown) {
      responseStatus = 0;
      responseBody = err instanceof Error ? err.message : "Unknown error";
      success = false;
    }

    const durationMs = Date.now() - start;

    // Log every attempt
    await db.insert(webhookDeliveryLog).values({
      subscriptionId,
      event,
      payload: { event, data, timestamp },
      responseStatus,
      responseBody,
      durationMs,
      attempt,
      success,
    });

    if (success) {
      // Reset failure count on success, update last delivery info
      await db
        .update(webhookSubscriptions)
        .set({
          failureCount: 0,
          lastDeliveryAt: new Date(),
          lastDeliveryStatus: responseStatus,
        })
        .where(eq(webhookSubscriptions.id, subscriptionId));
      return;
    }

    // Exponential backoff before retry
    if (attempt < MAX_RETRIES) {
      await new Promise((r) => setTimeout(r, BASE_BACKOFF_MS * Math.pow(2, attempt - 1)));
    }
  }

  // All retries exhausted — increment failure count, preserve last actual status
  await db
    .update(webhookSubscriptions)
    .set({
      failureCount: sql`${webhookSubscriptions.failureCount} + 1`,
      lastDeliveryAt: new Date(),
    })
    .where(eq(webhookSubscriptions.id, subscriptionId));

  // Circuit breaker: auto-disable after too many consecutive failures
  const [sub] = await db
    .select()
    .from(webhookSubscriptions)
    .where(eq(webhookSubscriptions.id, subscriptionId))
    .limit(1);

  if (sub && sub.failureCount >= sub.maxFailures) {
    await db
      .update(webhookSubscriptions)
      .set({ isActive: false })
      .where(eq(webhookSubscriptions.id, subscriptionId));
    console.warn(`[webhook] Subscription ${subscriptionId} auto-disabled after ${sub.failureCount} consecutive failures`);
  }
}

// Main entry point: dispatch an event to all matching active subscriptions
export async function dispatchEvent(
  event: WebhookEventType,
  data: Record<string, unknown>
): Promise<void> {
  try {
    const subs = await db
      .select()
      .from(webhookSubscriptions)
      .where(eq(webhookSubscriptions.isActive, true));

    // Filter subscriptions that listen for this event
    const matching = subs.filter((s) => s.events.includes(event));

    if (matching.length === 0) return;

    // Fire-and-forget: dispatch all deliveries in parallel without blocking the caller
    for (const sub of matching) {
      deliverWebhook(sub.id, sub.url, sub.signingSecret, event, data).catch((err) => {
        console.error(`[webhook] Delivery error for subscription ${sub.id}:`, err);
      });
    }
  } catch (err) {
    console.error("[webhook] dispatchEvent error:", err);
  }
}
