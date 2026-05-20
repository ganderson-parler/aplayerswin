import { pgTable, serial, text, boolean, timestamp, integer, jsonb, real, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

export const subscriptionPlans = pgTable("subscription_plans", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  priceMonthly: integer("price_monthly").notNull(),
  priceAnnual: integer("price_annual").notNull(),
  features: text("features").array(),
  limits: jsonb("limits"),
  stripeProductId: text("stripe_product_id"),
  stripePriceIdMonthly: text("stripe_price_id_monthly"),
  stripePriceIdAnnual: text("stripe_price_id_annual"),
  appleProductIdMonthly: text("apple_product_id_monthly"),
  appleProductIdAnnual: text("apple_product_id_annual"),
  googleProductIdMonthly: text("google_product_id_monthly"),
  googleProductIdAnnual: text("google_product_id_annual"),
  sortOrder: integer("sort_order").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  isFeatured: boolean("is_featured").default(false).notNull(),
  assignedRoleIds: integer("assigned_role_ids").array(),
  gatedTopicIds: text("gated_topic_ids").array(),
  gatedCourseIds: text("gated_course_ids").array(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const userSubscriptions = pgTable("user_subscriptions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).unique().notNull(),
  planId: integer("plan_id").references(() => subscriptionPlans.id).notNull(),
  source: text("source").notNull(),
  status: text("status").notNull(),
  billingInterval: text("billing_interval"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeCustomerId: text("stripe_customer_id"),
  appleOriginalTransactionId: text("apple_original_transaction_id"),
  googleOrderId: text("google_order_id"),
  googlePurchaseToken: text("google_purchase_token"),
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),
  cancelledAt: timestamp("cancelled_at"),
  // True while an IAP renewal is in billing-retry / grace-period. Status stays
  // "active" (so plan-gating keeps working) and the UI shows a recovery banner.
  inBillingRetry: boolean("in_billing_retry").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Audit log of received Apple/Google IAP webhook events. Used for idempotency
// (notificationUUID / Pub/Sub messageId) and for the admin health view.
// Uniqueness is scoped per platform so the rare case of a cross-platform id
// collision can't drop a valid event as a "duplicate".
export const iapWebhookEvents = pgTable("iap_webhook_events", {
  id: serial("id").primaryKey(),
  platform: text("platform").notNull(), // "apple" | "google"
  eventId: text("event_id").notNull(),
  notificationType: text("notification_type"),
  notificationSubtype: text("notification_subtype"),
  userId: integer("user_id"),
  subscriptionId: integer("subscription_id"),
  appliedStatus: text("applied_status"),
  errorMessage: text("error_message"),
  rawPayload: jsonb("raw_payload"),
  receivedAt: timestamp("received_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("iap_webhook_events_platform_event_id_unique").on(table.platform, table.eventId),
]);

export const userEntitlements = pgTable("user_entitlements", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).unique().notNull(),
  planLevel: text("plan_level").notNull(),
  features: jsonb("features").notNull(),
  limits: jsonb("limits").notNull(),
  source: text("source").notNull(),
  expiresAt: timestamp("expires_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const productPurchases = pgTable("product_purchases", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  cardId: text("card_id").notNull(),
  stripeSessionId: text("stripe_session_id"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  amount: integer("amount").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const pendingCheckouts = pgTable("pending_checkouts", {
  id: serial("id").primaryKey(),
  nonce: text("nonce").notNull().unique(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  planId: integer("plan_id").notNull(),
  billingInterval: text("billing_interval").notNull(),
  stripeCustomerId: text("stripe_customer_id").notNull(),
  stripeSubscriptionId: text("stripe_subscription_id").notNull(),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // Set the first time the nonce is successfully consumed to issue a JWT.
  // Once populated, subsequent attempts to redeem the same nonce are rejected
  // so a completed checkout token cannot be replayed as a persistent login credential.
  usedAt: timestamp("used_at"),
  // Nullable: legacy in-flight rows pre-dating the web checkout
  // checkbox don't have them; the provisioner falls back to the
  // currently-published version when null.
  acceptedCocVersion: text("accepted_coc_version"),
  acceptedTermsVersion: text("accepted_terms_version"),
  acceptedPrivacyVersion: text("accepted_privacy_version"),
});

export type SubscriptionPlan = typeof subscriptionPlans.$inferSelect;
export type UserSubscription = typeof userSubscriptions.$inferSelect;
export type UserEntitlement = typeof userEntitlements.$inferSelect;
export type ProductPurchase = typeof productPurchases.$inferSelect;
export type PendingCheckout = typeof pendingCheckouts.$inferSelect;
export type IapWebhookEvent = typeof iapWebhookEvents.$inferSelect;
