import { pgTable, serial, text, integer, timestamp, boolean, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Outbound webhook subscriptions configured by admin
export const webhookSubscriptions = pgTable("webhook_subscriptions", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  events: text("events").array().notNull(),
  signingSecret: text("signing_secret").notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  failureCount: integer("failure_count").default(0).notNull(),
  maxFailures: integer("max_failures").default(10).notNull(),
  lastDeliveryAt: timestamp("last_delivery_at"),
  lastDeliveryStatus: integer("last_delivery_status"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Log of every outbound webhook delivery attempt
export const webhookDeliveryLog = pgTable("webhook_delivery_log", {
  id: serial("id").primaryKey(),
  subscriptionId: text("subscription_id").references(() => webhookSubscriptions.id).notNull(),
  event: text("event").notNull(),
  payload: jsonb("payload").notNull(),
  responseStatus: integer("response_status"),
  responseBody: text("response_body"),
  durationMs: integer("duration_ms"),
  attempt: integer("attempt").default(1).notNull(),
  success: boolean("success"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Inbound API keys for external systems to push events
export const inboundApiKeys = pgTable("inbound_api_keys", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),
  keyHash: text("key_hash").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  lastUsedAt: timestamp("last_used_at"),
  expiresAt: timestamp("expires_at"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Log of inbound events received via API
export const inboundEvents = pgTable("inbound_events", {
  id: serial("id").primaryKey(),
  apiKeyId: integer("api_key_id").references(() => inboundApiKeys.id).notNull(),
  eventType: text("event_type").notNull(),
  externalId: text("external_id"),
  payload: jsonb("payload").notNull(),
  status: text("status").default("pending").notNull(),
  errorMessage: text("error_message"),
  processedAt: timestamp("processed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("inbound_events_external_id_unique").on(table.externalId).where(sql`${table.externalId} IS NOT NULL`),
]);

export type WebhookSubscription = typeof webhookSubscriptions.$inferSelect;
export type WebhookDeliveryLog = typeof webhookDeliveryLog.$inferSelect;
export type InboundApiKey = typeof inboundApiKeys.$inferSelect;
export type InboundEvent = typeof inboundEvents.$inferSelect;
