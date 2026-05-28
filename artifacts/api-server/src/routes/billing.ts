import { Router, type IRouter } from "express";
import type Stripe from "stripe";
import { eq, desc, and, sql, isNull } from "drizzle-orm";
import { db } from "@workspace/db";
import { subscriptionPlans, userSubscriptions, userEntitlements, users, userProfiles, memberRoles, userRoleAssignments, roleAuditLog, productPurchases, cards, pendingCheckouts, iapWebhookEvents, legalDocumentVersions, legalDocumentAcceptances } from "@workspace/db/schema";
import { requireAuth, requireRole, optionalAuth, signToken, verifyToken } from "../shared/auth";
import { ok, error, generateId, getAppUrl } from "../shared/utils";
import { z } from "zod";
import bcrypt from "bcrypt";
import { sendPaymentFailedEmail } from "../services/email";
import { markUserSignupActive, invalidateSubscriptionGateCache } from "../shared/subscription-gate";

const router: IRouter = Router();

const PLATFORM_FEE_PERCENT = 4;

export async function getStripeClient() {
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey) return null;
  const stripe = (await import("stripe")).default;
  return new stripe(stripeKey);
}

export function getConnectedAccountId(): string | undefined {
  return process.env.STRIPE_CONNECTED_ACCOUNT_ID || undefined;
}

// --- Admin Plan CRUD ---

const createPlanSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  priceMonthly: z.number().int().min(0),
  priceAnnual: z.number().int().min(0),
  features: z.array(z.string()).optional(),
  limits: z.record(z.unknown()).optional(),
  appleProductIdMonthly: z.string().optional().nullable(),
  appleProductIdAnnual: z.string().optional().nullable(),
  googleProductIdMonthly: z.string().optional().nullable(),
  googleProductIdAnnual: z.string().optional().nullable(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
  isFeatured: z.boolean().optional(),
  assignedRoleIds: z.array(z.number().int()).optional(),
  gatedTopicIds: z.array(z.string()).optional(),
  gatedCourseIds: z.array(z.string()).optional(),
});

const updatePlanSchema = createPlanSchema.partial();

router.get("/admin/plans", requireAuth, requireRole("admin"), async (_req, res) => {
  const plans = await db.select().from(subscriptionPlans).orderBy(subscriptionPlans.sortOrder);
  ok(res, plans);
});

router.get("/admin/plans/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id);
  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, id));
  if (!plan) return error(res, "Plan not found", 404);
  ok(res, plan);
});

router.post("/admin/plans", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createPlanSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid plan data");
  const [plan] = await db.insert(subscriptionPlans).values(parsed.data).returning();
  ok(res, plan, 201);
});

router.patch("/admin/plans/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id);
  const parsed = updatePlanSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid plan data");
  const [plan] = await db.update(subscriptionPlans).set(parsed.data).where(eq(subscriptionPlans.id, id)).returning();
  if (!plan) return error(res, "Plan not found", 404);
  ok(res, plan);
});

router.delete("/admin/plans/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id);
  const [plan] = await db.update(subscriptionPlans)
    .set({ isActive: false })
    .where(eq(subscriptionPlans.id, id))
    .returning();
  if (!plan) return error(res, "Plan not found", 404);
  ok(res, { message: "Plan archived" });
});

// Sync plan to Stripe — creates product + prices
// Requires STRIPE_SECRET_KEY env var
router.post("/admin/plans/:id/sync-stripe", requireAuth, requireRole("admin"), async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured. Set STRIPE_SECRET_KEY.", 503);
  const connectedAccount = getConnectedAccountId();

  const id = parseInt(req.params.id);
  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, id));
  if (!plan) return error(res, "Plan not found", 404);

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};

    let productId = plan.stripeProductId;
    if (productId) {
      await stripeClient.products.update(productId, { name: plan.name, description: plan.description || undefined }, opts);
    } else {
      const product = await stripeClient.products.create({ name: plan.name, description: plan.description || undefined }, opts);
      productId = product.id;
    }

    if (plan.stripePriceIdMonthly) {
      try { await stripeClient.prices.update(plan.stripePriceIdMonthly, { active: false }, opts); } catch {}
    }
    if (plan.stripePriceIdAnnual) {
      try { await stripeClient.prices.update(plan.stripePriceIdAnnual, { active: false }, opts); } catch {}
    }

    const monthlyPrice = await stripeClient.prices.create({
      product: productId,
      unit_amount: plan.priceMonthly,
      currency: "usd",
      recurring: { interval: "month" },
    }, opts);
    const annualPrice = await stripeClient.prices.create({
      product: productId,
      unit_amount: plan.priceAnnual,
      currency: "usd",
      recurring: { interval: "year" },
    }, opts);

    const [updated] = await db.update(subscriptionPlans).set({
      stripeProductId: productId,
      stripePriceIdMonthly: monthlyPrice.id,
      stripePriceIdAnnual: annualPrice.id,
    }).where(eq(subscriptionPlans.id, id)).returning();

    ok(res, updated);
  } catch (e: any) {
    error(res, `Stripe sync failed: ${e.message}`, 500);
  }
});

// --- Public Config ---

router.get("/billing/config", async (_req, res) => {
  const connectedAccount = getConnectedAccountId();
  ok(res, {
    connectedAccountId: connectedAccount || null,
  });
});

// --- Public Plan Listing ---

router.get("/billing/plans", async (_req, res) => {
  const plans = await db.select().from(subscriptionPlans)
    .where(eq(subscriptionPlans.isActive, true))
    .orderBy(subscriptionPlans.sortOrder);
  ok(res, plans);
});

// --- Member Subscription ---

router.get("/billing/subscription", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const [sub] = await db.select({
    subscription: userSubscriptions,
    plan: subscriptionPlans,
  }).from(userSubscriptions)
    .leftJoin(subscriptionPlans, eq(userSubscriptions.planId, subscriptionPlans.id))
    .where(eq(userSubscriptions.userId, userId));

  const [entitlement] = await db.select().from(userEntitlements).where(eq(userEntitlements.userId, userId));

  ok(res, {
    subscription: sub?.subscription || null,
    plan: sub?.plan || null,
    entitlements: entitlement || null,
  });
});

// --- Stripe Customer Portal (self-serve payment-method updates + invoice retry) ---

router.post("/billing/portal-session", requireAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const userId = req.user!.userId;
  const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
  if (!existingSub?.stripeCustomerId) {
    return error(res, "No Stripe customer found for this account", 404);
  }

  const returnUrl = `${getAppUrl()}/app/billing`;

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};
    const session = await stripeClient.billingPortal.sessions.create({
      customer: existingSub.stripeCustomerId,
      return_url: returnUrl,
    }, opts);
    ok(res, { url: session.url });
  } catch (e: any) {
    error(res, `Could not open billing portal: ${e.message}`, 500);
  }
});

// --- Self-serve cancel / resume (Stripe-source subscriptions only) ---
//
// `cancel` flips the Stripe subscription to cancel_at_period_end so the
// member retains access through the period they already paid for. `resume`
// undoes that flag while the subscription is still active. Both routes
// optimistically mirror the new state into our DB row so the UI updates
// immediately; the customer.subscription.updated webhook will arrive shortly
// after and overwrite with the authoritative Stripe state.

router.post("/billing/cancel", requireAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const userId = req.user!.userId;
  const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
  if (!existingSub) return error(res, "No subscription found", 404);
  if (existingSub.source !== "stripe") {
    return error(res, "This subscription must be cancelled in your App Store or Play Store account", 400);
  }
  if (!existingSub.stripeSubscriptionId) {
    return error(res, "No Stripe subscription found for this account", 404);
  }
  if (!["active", "trialing", "past_due"].includes(existingSub.status)) {
    return error(res, `Cannot cancel a subscription in '${existingSub.status}' state`, 400);
  }

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};
    const updated = await stripeClient.subscriptions.update(
      existingSub.stripeSubscriptionId,
      { cancel_at_period_end: true },
      opts,
    );
    // Keep entitled status; status flips on customer.subscription.deleted.
    await db.update(userSubscriptions).set({
      cancelledAt: new Date(),
      currentPeriodEnd: updated.current_period_end
        ? new Date(updated.current_period_end * 1000)
        : existingSub.currentPeriodEnd,
    }).where(eq(userSubscriptions.id, existingSub.id));
    invalidateSubscriptionGateCache(userId);
    ok(res, {
      cancelAtPeriodEnd: true,
      currentPeriodEnd: updated.current_period_end
        ? new Date(updated.current_period_end * 1000).toISOString()
        : existingSub.currentPeriodEnd?.toISOString() ?? null,
    });
  } catch (e: any) {
    req.log.error({ err: e, userId }, "stripe subscription cancel failed");
    error(res, `Could not cancel subscription: ${e.message}`, 500);
  }
});

router.post("/billing/resume", requireAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const userId = req.user!.userId;
  const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
  if (!existingSub) return error(res, "No subscription found", 404);
  if (existingSub.source !== "stripe") {
    return error(res, "This subscription must be managed in your App Store or Play Store account", 400);
  }
  if (!existingSub.stripeSubscriptionId) {
    return error(res, "No Stripe subscription found for this account", 404);
  }
  if (!existingSub.cancelledAt) {
    return error(res, "Only a subscription scheduled to cancel can be resumed", 400);
  }

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};
    const updated = await stripeClient.subscriptions.update(
      existingSub.stripeSubscriptionId,
      { cancel_at_period_end: false },
      opts,
    );
    const newStatus = typeof updated.status === "string" ? updated.status : existingSub.status;
    await db.update(userSubscriptions).set({
      status: newStatus,
      cancelledAt: null,
      currentPeriodEnd: updated.current_period_end
        ? new Date(updated.current_period_end * 1000)
        : existingSub.currentPeriodEnd,
    }).where(eq(userSubscriptions.id, existingSub.id));
    invalidateSubscriptionGateCache(userId);
    ok(res, { cancelAtPeriodEnd: false, status: newStatus });
  } catch (e: any) {
    req.log.error({ err: e, userId }, "stripe subscription resume failed");
    error(res, `Could not resume subscription: ${e.message}`, 500);
  }
});

// --- Stripe Checkout ---

router.post("/billing/checkout", requireAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const schema = z.object({
    planId: z.number().int(),
    interval: z.enum(["monthly", "annual"]),
    successUrl: z.string().url().optional(),
    cancelUrl: z.string().url().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid checkout data");

  const { planId, interval, successUrl, cancelUrl } = parsed.data;
  const userId = req.user!.userId;

  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
  if (!plan || !plan.isActive) return error(res, "Plan not found or inactive", 404);

  const priceId = interval === "monthly" ? plan.stripePriceIdMonthly : plan.stripePriceIdAnnual;
  if (!priceId) return error(res, "Plan not synced to Stripe yet. Admin must sync the plan first.");

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};

    const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
    let customerId = existingSub?.stripeCustomerId;

    if (!customerId) {
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      const customer = await stripeClient.customers.create({
        email: user.email,
        metadata: { userId: String(userId) },
      }, opts);
      customerId = customer.id;
    }

    const sessionParams: Record<string, unknown> = {
      customer: customerId,
      mode: "subscription",
      payment_method_types: ["card"],
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: successUrl || `${req.headers.origin || ""}/app/billing?success=true`,
      cancel_url: cancelUrl || `${req.headers.origin || ""}/app/billing?cancelled=true`,
      client_reference_id: String(userId),
      metadata: { userId: String(userId), planId: String(planId), interval },
    };
    if (connectedAccount) {
      sessionParams.subscription_data = {
        application_fee_percent: PLATFORM_FEE_PERCENT,
      };
    }

    const session = await stripeClient.checkout.sessions.create(sessionParams as any, opts);

    ok(res, { sessionId: session.id, url: session.url });
  } catch (e: any) {
    error(res, `Checkout failed: ${e.message}`, 500);
  }
});

// --- Product Checkout (one-time payment) ---

router.post("/billing/product-checkout", requireAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const schema = z.object({
    cardId: z.string(),
    successUrl: z.string().url().optional(),
    cancelUrl: z.string().url().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid checkout data");

  const { cardId, successUrl, cancelUrl } = parsed.data;
  const userId = req.user!.userId;

  const [card] = await db.select().from(cards).where(eq(cards.id, cardId)).limit(1);
  if (!card || card.type !== "product") return error(res, "Product card not found", 404);
  if (card.status !== "published") return error(res, "This product is not available", 400);

  const metadata = card.metadata as Record<string, unknown> | null;
  if (!metadata || typeof metadata.price !== "number") return error(res, "Invalid product metadata", 400);

  const price = metadata.price as number;
  const inventory = metadata.inventory as number | null | undefined;

  if (inventory !== null && inventory !== undefined && inventory <= 0) {
    return error(res, "This product is sold out", 400);
  }

  const [existingPurchase] = await db.select().from(productPurchases)
    .where(and(
      eq(productPurchases.userId, userId),
      eq(productPurchases.cardId, cardId),
    ))
    .orderBy(desc(productPurchases.createdAt))
    .limit(1);

  if (existingPurchase?.status === "completed") {
    return error(res, "You have already purchased this product", 400);
  }

  if (existingPurchase?.status === "pending") {
    const pendingAge = Date.now() - new Date(existingPurchase.createdAt).getTime();
    const THIRTY_MINUTES = 30 * 60 * 1000;
    if (pendingAge < THIRTY_MINUTES) {
      return error(res, "You already have a pending checkout for this product. Please complete or wait for it to expire.", 400);
    }
    await db.update(productPurchases).set({ status: "expired" })
      .where(eq(productPurchases.id, existingPurchase.id));
  }

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};

    const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
    let customerId = existingSub?.stripeCustomerId;

    if (!customerId) {
      const [user] = await db.select().from(users).where(eq(users.id, userId));
      const customer = await stripeClient.customers.create({
        email: user.email,
        metadata: { userId: String(userId) },
      }, opts);
      customerId = customer.id;
    }

    const lineItems = metadata.stripePriceId
      ? [{ price: metadata.stripePriceId as string, quantity: 1 }]
      : [{
          price_data: {
            currency: "usd" as const,
            unit_amount: price,
            product_data: { name: card.title || "Product" },
          },
          quantity: 1,
        }];

    const applicationFee = connectedAccount ? Math.round(price * PLATFORM_FEE_PERCENT / 100) : undefined;

    const sessionParams: Record<string, unknown> = {
      customer: customerId,
      mode: "payment",
      payment_method_types: ["card"],
      line_items: lineItems,
      success_url: successUrl || `${req.headers.origin || ""}/app?purchase=success`,
      cancel_url: cancelUrl || `${req.headers.origin || ""}/app?purchase=cancelled`,
      client_reference_id: String(userId),
      metadata: {
        userId: String(userId),
        cardId,
        type: "product_purchase",
      },
    };
    if (applicationFee) {
      sessionParams.payment_intent_data = { application_fee_amount: applicationFee };
    }

    const session = await stripeClient.checkout.sessions.create(sessionParams as any, opts);

    await db.insert(productPurchases).values({
      userId,
      cardId,
      stripeSessionId: session.id,
      amount: price,
      status: "pending",
    });

    ok(res, { sessionId: session.id, url: session.url });
  } catch (e: any) {
    error(res, `Product checkout failed: ${e.message}`, 500);
  }
});

// --- Get user's product purchases ---

router.get("/billing/product-purchases", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const purchases = await db.select().from(productPurchases)
    .where(and(
      eq(productPurchases.userId, userId),
      eq(productPurchases.status, "completed"),
    ))
    .orderBy(desc(productPurchases.createdAt));

  ok(res, purchases.map(p => ({
    ...p,
    createdAt: p.createdAt.toISOString(),
  })));
});

// --- Stripe Webhook ---
// NOTE: This endpoint needs raw body for signature verification.
// It must be mounted BEFORE express.json() middleware in production.
// For now, we handle both raw and parsed body.

router.post("/billing/webhook", async (req, res) => {
  const stripeClient = await getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripeClient || !webhookSecret) return error(res, "Stripe not configured", 503);
  // Connect-routing options for any Stripe API calls the handlers make
  // (e.g. the pending-checkout backstop hits customers.update +
  // subscriptions.update), so they target the same connected account
  // that the checkout-intent endpoint used.
  const connectedAccount = getConnectedAccountId();
  const opts: Stripe.RequestOptions = connectedAccount ? { stripeAccount: connectedAccount } : {};

  try {

    const sig = req.headers["stripe-signature"] as string;
    const rawBody = (req as any).rawBody;
    if (!rawBody) return error(res, "Missing raw body for webhook signature verification", 400);
    const event = stripeClient.webhooks.constructEvent(rawBody, sig, webhookSecret);

    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as any;
        const checkoutType = session.metadata?.type;

        // Handle product (one-time) purchases separately from subscriptions
        if (checkoutType === "product_purchase") {
          const userId = parseInt(session.metadata?.userId);
          const cardId = session.metadata?.cardId;
          if (!userId || !cardId) break;

          // Idempotency: only process if the purchase is still pending (prevents duplicate processing on Stripe retries)
          const [pendingPurchase] = await db.select().from(productPurchases)
            .where(and(
              eq(productPurchases.stripeSessionId, session.id),
              eq(productPurchases.userId, userId),
              eq(productPurchases.status, "pending"),
            )).limit(1);

          if (!pendingPurchase) break;

          // Always mark purchase as completed first — payment was successful, so access must be granted
          await db.update(productPurchases).set({
            status: "completed",
            stripePaymentIntentId: session.payment_intent,
          }).where(eq(productPurchases.id, pendingPurchase.id));

          // Atomically update inventory and purchaseCount
          await db.execute(sql`
            UPDATE cards SET
              metadata = jsonb_set(
                jsonb_set(
                  metadata::jsonb,
                  '{purchaseCount}',
                  to_jsonb(COALESCE((metadata->>'purchaseCount')::int, 0) + 1)
                ),
                '{inventory}',
                CASE
                  WHEN metadata->>'inventory' IS NOT NULL AND (metadata->>'inventory')::int > 0
                  THEN to_jsonb((metadata->>'inventory')::int - 1)
                  ELSE COALESCE(metadata->'inventory', 'null'::jsonb)
                END
              ),
              updated_at = NOW()
            WHERE id = ${cardId}
          `);

          // Auto-assign roles if the product has a Stripe price ID matching a role's purchaseProductIds
          const [productCard] = await db.select().from(cards).where(eq(cards.id, cardId)).limit(1);
          const meta = productCard?.metadata as Record<string, unknown> | null;
          if (meta?.stripePriceId) {
            await assignProductPurchaseRoles(userId, meta.stripePriceId as string);
          }
          break;
        }

        // Standard subscription checkout
        const userId = parseInt(session.client_reference_id || session.metadata?.userId);
        const planId = parseInt(session.metadata?.planId);
        const interval = session.metadata?.interval || "monthly";
        if (!userId || !planId) break;

        await syncSubscription(userId, planId, {
          source: "stripe",
          status: "active",
          billingInterval: interval,
          stripeSubscriptionId: session.subscription,
          stripeCustomerId: session.customer,
        });
        await assignPurchaseRoles(userId, planId);
        break;
      }
      case "checkout.session.expired": {
        const expiredSession = event.data.object as { id: string; metadata?: { type?: string; userId?: string; cardId?: string } };
        if (expiredSession.metadata?.type === "product_purchase") {
          const expUserId = parseInt(expiredSession.metadata?.userId || "");
          if (expUserId) {
            await db.update(productPurchases).set({ status: "expired" })
              .where(and(
                eq(productPurchases.stripeSessionId, expiredSession.id),
                eq(productPurchases.userId, expUserId),
                eq(productPurchases.status, "pending"),
              ));
          }
        }
        break;
      }
      case "customer.subscription.updated": {
        const sub = event.data.object as any;
        const customerId = sub.customer;
        const [existing] = await db.select().from(userSubscriptions)
          .where(eq(userSubscriptions.stripeCustomerId, customerId));
        if (!existing) {
          // No local user_subscriptions row for this customer yet — the
          // new-account flow may have crashed in /checkout-confirm before
          // the user was even created. Try to recover from the
          // pending_checkouts row keyed by this subscription id so the
          // paying customer doesn't end up stranded with no account.
          await tryRecoverFromPendingCheckout(sub.id, stripeClient, opts, req.log);
          break;
        }

        // Mirror Stripe's status verbatim. For cancel_at_period_end we keep
        // the entitled status and only stamp cancelledAt — the actual flip to
        // "cancelled" happens on customer.subscription.deleted at period end,
        // preserving access through the already-paid-for period.
        const status: string = typeof sub.status === "string" ? sub.status : "active";
        await db.update(userSubscriptions).set({
          status,
          currentPeriodStart: new Date(sub.current_period_start * 1000),
          currentPeriodEnd: new Date(sub.current_period_end * 1000),
          cancelledAt: sub.cancel_at_period_end ? new Date() : null,
        }).where(eq(userSubscriptions.id, existing.id));

        // Treat both active and trialing as entitled — Stripe uses "trialing" during
        // any trial window and we do not want to lock those members out.
        const entitled = status === "active" || status === "trialing";
        await syncEntitlements(existing.userId, existing.planId, entitled ? "stripe" : "free");
        // Task #259: bust the subscription gate cache so a status flip
        // (e.g. active → past_due, or recovery → active) takes effect on
        // the user's next request rather than waiting up to 30 s.
        invalidateSubscriptionGateCache(existing.userId);
        if (entitled) {
          // First successful Stripe sync also flips a freshly-registered
          // pending_payment user to active so the client gate stops
          // redirecting them to /checkout.
          await markUserSignupActive(existing.userId);
        }
        break;
      }
      case "invoice.payment_failed": {
        const invoice = event.data.object as any;
        const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
        if (!customerId) break;

        // Only act on subscription-cycle invoices. A failed one-off invoice on the
        // same customer (e.g. a product purchase) must not flip the subscription to
        // past_due or trigger a misleading "renewal failed" email.
        const invoiceSubId = typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id;
        const billingReason: string | undefined = invoice.billing_reason;
        const isSubscriptionInvoice = !!invoiceSubId ||
          (typeof billingReason === "string" && billingReason.startsWith("subscription_"));
        if (!isSubscriptionInvoice) break;

        const [existing] = await db.select().from(userSubscriptions)
          .where(eq(userSubscriptions.stripeCustomerId, customerId));
        if (!existing) break;

        if (invoiceSubId && existing.stripeSubscriptionId && invoiceSubId !== existing.stripeSubscriptionId) break;

        // Reflect past_due in our row so the gating + banner kick in immediately,
        // even if customer.subscription.updated arrives slightly later.
        if (existing.status !== "past_due") {
          await db.update(userSubscriptions)
            .set({ status: "past_due" })
            .where(eq(userSubscriptions.id, existing.id));
          await syncEntitlements(existing.userId, existing.planId, "free");
          invalidateSubscriptionGateCache(existing.userId);
        }

        // Only notify on the first failure for this invoice. Stripe Smart Retries
        // re-fires invoice.payment_failed for each retry attempt; we don't want to
        // spam members. attempt_count is 1 on the initial failure.
        const isFirstAttempt = typeof invoice.attempt_count !== "number" || invoice.attempt_count <= 1;

        const [user] = await db.select().from(users).where(eq(users.id, existing.userId));
        if (isFirstAttempt && user?.email) {
          const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, user.id));
          const billingLink = `${getAppUrl()}/app/billing`;
          // Stripe's invoice.charge field is usually an unexpanded ID string, so
          // failure_message there is rarely populated on the webhook payload.
          // last_payment_error / last_finalization_error are the reliable sources.
          const lastPaymentError = invoice.last_payment_error || invoice.payment_intent?.last_payment_error;
          const failureReason: string | null =
            lastPaymentError?.message ||
            invoice.last_finalization_error?.message ||
            (typeof invoice.charge === "object" ? invoice.charge?.failure_message : null) ||
            null;
          const amountCents = typeof invoice.amount_due === "number" ? invoice.amount_due : null;
          const currency = (invoice.currency || "usd").toUpperCase();
          const amountDisplay = amountCents !== null
            ? `${currency} $${(amountCents / 100).toFixed(2)}`
            : null;
          await sendPaymentFailedEmail(
            user.email,
            billingLink,
            profile?.firstName || null,
            failureReason,
            amountDisplay,
          );
        }
        break;
      }
      case "invoice.payment_succeeded": {
        // After Stripe Smart Retries succeed, customer.subscription.updated will follow
        // and flip status back to active. We don't need to duplicate that work here, but
        // we defensively re-sync entitlements so a missed subscription.updated doesn't
        // strand a member as past_due.
        const invoice = event.data.object as any;
        const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
        if (!customerId) break;

        // Only act on subscription-cycle invoices. One-off invoices (e.g. product
        // purchases on the same customer) must not flip subscription state.
        const invoiceSubId = typeof invoice.subscription === "string" ? invoice.subscription : invoice.subscription?.id;
        const billingReason: string | undefined = invoice.billing_reason;
        const isSubscriptionInvoice = !!invoiceSubId ||
          (typeof billingReason === "string" && billingReason.startsWith("subscription_"));
        if (!isSubscriptionInvoice) break;

        const [existing] = await db.select().from(userSubscriptions)
          .where(eq(userSubscriptions.stripeCustomerId, customerId));
        if (!existing) {
          // Same backstop as customer.subscription.updated: invoice.payment_succeeded
          // is the most reliable "money has actually moved" signal, so it's a
          // good place to recover a stranded new-account checkout.
          await tryRecoverFromPendingCheckout(invoiceSubId, stripeClient, opts, req.log);
          break;
        }

        // If we know the subscription id on both sides, require them to match.
        if (invoiceSubId && existing.stripeSubscriptionId && invoiceSubId !== existing.stripeSubscriptionId) break;

        if (existing.status !== "active") {
          await db.update(userSubscriptions)
            .set({ status: "active" })
            .where(eq(userSubscriptions.id, existing.id));
          await syncEntitlements(existing.userId, existing.planId, "stripe");
          await assignPurchaseRoles(existing.userId, existing.planId);
          invalidateSubscriptionGateCache(existing.userId);
          await markUserSignupActive(existing.userId);
        }
        break;
      }
      case "customer.subscription.deleted": {
        const sub = event.data.object as any;
        const customerId = sub.customer;
        const [existing] = await db.select().from(userSubscriptions)
          .where(eq(userSubscriptions.stripeCustomerId, customerId));
        if (!existing) break;

        await db.update(userSubscriptions).set({
          status: "expired",
          cancelledAt: new Date(),
        }).where(eq(userSubscriptions.id, existing.id));

        await syncEntitlements(existing.userId, existing.planId, "free");
        await deactivatePurchaseRoles(existing.userId);
        invalidateSubscriptionGateCache(existing.userId);
        break;
      }
    }

    res.json({ received: true });
  } catch (e: any) {
    error(res, `Webhook error: ${e.message}`, 400);
  }
});

// --- Stripe Elements Checkout (public, for new member acquisition) ---

function extractClientSecret(subscription: { latest_invoice: unknown }): string | null {
  const invoice = subscription.latest_invoice;
  if (!invoice || typeof invoice !== "object") return null;
  const invoiceObj = invoice as Record<string, unknown>;

  // Stripe API 2025-03-31.basil and later: invoice.payment_intent was removed
  // and replaced with invoice.confirmation_secret.client_secret. We try the
  // new shape first because that's what current Stripe SDK versions return,
  // and fall back to the legacy shape so older accounts/SDKs keep working.
  const cs = invoiceObj.confirmation_secret;
  if (cs && typeof cs === "object") {
    const secret = (cs as Record<string, unknown>).client_secret;
    if (typeof secret === "string" && secret) return secret;
  }

  const pi = invoiceObj.payment_intent;
  if (pi && typeof pi === "object") {
    const secret = (pi as Record<string, unknown>).client_secret;
    if (typeof secret === "string" && secret) return secret;
  }

  return null;
}

const checkoutIntentSchema = z.object({
  planId: z.number().int(),
  interval: z.enum(["monthly", "annual"]),
  email: z.string().email().optional(),
  password: z.string().min(8).optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  phone: z.string().optional(),
  // Optional at the schema level: logged-in upgrade flows omit them.
  // New-account checkouts are required to send all three (enforced
  // below alongside email/password).
  acceptedCodeOfConductVersion: z.string().min(1).max(32).optional(),
  acceptedTermsVersion: z.string().min(1).max(32).optional(),
  acceptedPrivacyVersion: z.string().min(1).max(32).optional(),
});

router.post("/billing/checkout-intent", optionalAuth, async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured. Set STRIPE_SECRET_KEY.", 503);
  const connectedAccount = getConnectedAccountId();

  const parsed = checkoutIntentSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid checkout data");

  const {
    planId,
    interval,
    email,
    password,
    firstName,
    lastName,
    acceptedCodeOfConductVersion,
    acceptedTermsVersion,
    acceptedPrivacyVersion,
  } = parsed.data;

  // For new-account (unauthenticated) checkout, require all three
  // acceptance versions before any Stripe call so the legal-audit
  // record always exists for the user we're about to create. Logged-in
  // upgrade flows skip this — their acceptance was recorded at
  // /auth/register.
  if (!req.user && (!acceptedCodeOfConductVersion || !acceptedTermsVersion || !acceptedPrivacyVersion)) {
    return error(
      res,
      "You must agree to the Terms of Use, Privacy Policy, and Code of Conduct to continue.",
      400,
    );
  }

  // Validate any submitted versions up-front against
  // legal_document_versions (matches /auth/register) so a bad/unseeded
  // version returns 400 before we create a Stripe customer/sub.
  const submittedAcceptances: Array<{ kind: "coc" | "terms" | "privacy"; version: string }> = [];
  if (acceptedCodeOfConductVersion) submittedAcceptances.push({ kind: "coc", version: acceptedCodeOfConductVersion });
  if (acceptedTermsVersion) submittedAcceptances.push({ kind: "terms", version: acceptedTermsVersion });
  if (acceptedPrivacyVersion) submittedAcceptances.push({ kind: "privacy", version: acceptedPrivacyVersion });
  if (submittedAcceptances.length > 0) {
    const known = await db
      .select({ kind: legalDocumentVersions.kind, version: legalDocumentVersions.version })
      .from(legalDocumentVersions)
      .where(
        sql`(${legalDocumentVersions.kind}, ${legalDocumentVersions.version}) IN (${sql.join(
          submittedAcceptances.map((a) => sql`(${a.kind}, ${a.version})`),
          sql`, `,
        )})`,
      );
    for (const want of submittedAcceptances) {
      if (!known.find((k) => k.kind === want.kind && k.version === want.version)) {
        return error(
          res,
          `Invalid ${want.kind === "coc" ? "Code of Conduct" : want.kind === "terms" ? "Terms of Use" : "Privacy Policy"} version`,
          400,
        );
      }
    }
  }

  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
  if (!plan || !plan.isActive) return error(res, "Plan not found or inactive", 404);

  const priceId = interval === "monthly" ? plan.stripePriceIdMonthly : plan.stripePriceIdAnnual;
  if (!priceId) return error(res, "Plan not synced to Stripe yet. Admin must sync the plan first.");

  try {
    const opts = connectedAccount ? { stripeAccount: connectedAccount } : {};

    if (req.user) {
      const userId = req.user.userId;
      const userEmail = req.user.email;

      const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
      if (existingSub?.status === "active") {
        return error(res, "You already have an active subscription. Manage it from your billing page.", 400);
      }

      let customerId = existingSub?.stripeCustomerId;
      if (!customerId) {
        const customer = await stripeClient.customers.create({
          email: userEmail,
          metadata: { userId: String(userId) },
        }, opts);
        customerId = customer.id;
      }

      const subParams: Record<string, unknown> = {
        customer: customerId,
        items: [{ price: priceId }],
        payment_behavior: "default_incomplete",
        payment_settings: { save_default_payment_method: "on_subscription" },
        // Stripe API 2025-03-31.basil and later returns the client_secret
        // under invoice.confirmation_secret. Older accounts still expose
        // invoice.payment_intent, so we expand both and let
        // extractClientSecret() pick whichever is present.
        expand: ["latest_invoice.confirmation_secret", "latest_invoice.payment_intent"],
        metadata: { userId: String(userId), planId: String(planId), interval },
      };
      if (connectedAccount) {
        subParams.application_fee_percent = PLATFORM_FEE_PERCENT;
      }

      const subscription = await stripeClient.subscriptions.create(subParams as any, opts);

      const clientSecret = extractClientSecret(subscription);
      if (!clientSecret) {
        req.log.error({
          subscriptionId: subscription.id,
          subscriptionStatus: subscription.status,
          latestInvoiceKeys: subscription.latest_invoice && typeof subscription.latest_invoice === "object"
            ? Object.keys(subscription.latest_invoice as Record<string, unknown>)
            : null,
        }, "checkout-intent: extractClientSecret returned null for existing user");
        return error(res, "Failed to create payment intent", 500);
      }

      const [currentUser] = await db.select().from(users).where(eq(users.id, userId));
      if (currentUser?.mustChangePassword) {
        return error(res, "Password change required before checkout", 403);
      }
      const checkoutToken = signToken({ userId, email: userEmail, role: "checkout_existing", mustChangePassword: false });

      ok(res, {
        subscriptionId: subscription.id,
        clientSecret,
        checkoutToken,
      });
      return;
    }

    if (!email || !password) {
      return error(res, "Email and password are required for new accounts");
    }

    const normalizedEmail = email.toLowerCase();
    const existing = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
    if (existing.length > 0) {
      return error(res, "Email already registered. Please log in first.", 409);
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const customer = await stripeClient.customers.create({
      email: normalizedEmail,
      metadata: { pendingRegistration: "true" },
    }, opts);

    const subParams: Record<string, unknown> = {
      customer: customer.id,
      items: [{ price: priceId }],
      payment_behavior: "default_incomplete",
      payment_settings: { save_default_payment_method: "on_subscription" },
      // See note on the existing-user path: expand both shapes so we work
      // across Stripe API versions before and after 2025-03-31.basil.
      expand: ["latest_invoice.confirmation_secret", "latest_invoice.payment_intent"],
      metadata: { planId: String(planId), interval, pendingEmail: normalizedEmail },
    };
    if (connectedAccount) {
      subParams.application_fee_percent = PLATFORM_FEE_PERCENT;
    }

    const subscription = await stripeClient.subscriptions.create(subParams as any, opts);

    const clientSecret = extractClientSecret(subscription);
    if (!clientSecret) {
      req.log.error({
        subscriptionId: subscription.id,
        subscriptionStatus: subscription.status,
        latestInvoiceKeys: subscription.latest_invoice && typeof subscription.latest_invoice === "object"
          ? Object.keys(subscription.latest_invoice as Record<string, unknown>)
          : null,
      }, "checkout-intent: extractClientSecret returned null for new account");
      return error(res, "Failed to create payment intent", 500);
    }

    const nonce = generateId();
    await db.insert(pendingCheckouts).values({
      nonce,
      email: normalizedEmail,
      passwordHash,
      firstName: firstName || null,
      lastName: lastName || null,
      planId,
      billingInterval: interval,
      stripeCustomerId: customer.id,
      stripeSubscriptionId: subscription.id,
      status: "pending",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      acceptedCocVersion: acceptedCodeOfConductVersion ?? null,
      acceptedTermsVersion: acceptedTermsVersion ?? null,
      acceptedPrivacyVersion: acceptedPrivacyVersion ?? null,
    });

    ok(res, {
      subscriptionId: subscription.id,
      clientSecret,
      checkoutToken: nonce,
    });
  } catch (e: any) {
    // Without this log we lose the actual Stripe / DB error and only see
    // "Checkout failed" in deployment logs, which makes prod incidents
    // (e.g. invalid price, account misconfig, API-version drift) impossible
    // to diagnose without a redeploy.
    req.log.error({
      err: e,
      stripeCode: e?.code,
      stripeType: e?.type,
      stripeRequestId: e?.requestId,
      stripeStatusCode: e?.statusCode,
    }, "checkout-intent: handler threw");
    error(res, "Checkout failed. Please try again.", 500);
  }
});

const checkoutConfirmSchema = z.object({
  subscriptionId: z.string(),
  checkoutToken: z.string(),
});

router.post("/billing/checkout-confirm", async (req, res) => {
  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const parsed = checkoutConfirmSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid confirmation data");

  const { subscriptionId, checkoutToken } = parsed.data;

  // We deliberately do NOT filter by status="pending" here so that the
  // client can safely retry this endpoint after a transient failure: if
  // the Stripe webhook backstop has already provisioned the user
  // (status="completed") between the failed first call and the retry,
  // we still want to look the row up and hand back a fresh JWT instead
  // of bouncing the customer to "Invalid token". `provisionUserFromPendingCheckout`
  // is idempotent, so re-running it on a "completed" row is a no-op.
  const [pendingData] = await db.select().from(pendingCheckouts)
    .where(eq(pendingCheckouts.nonce, checkoutToken))
    .limit(1);

  let existingUserPayload: { userId: number; email: string; role: string } | null = null;

  if (!pendingData) {
    try {
      existingUserPayload = verifyToken(checkoutToken);
      if (existingUserPayload.role !== "checkout_existing") {
        return error(res, "Invalid checkout token", 401);
      }
    } catch {
      return error(res, "Invalid or expired checkout token", 401);
    }
  } else if (pendingData.status === "expired") {
    return error(res, "Checkout session has expired. Please start again.", 401);
  } else if (pendingData.status === "pending" && pendingData.expiresAt < new Date()) {
    // Only flip pending->expired on the time check; never demote a
    // completed row just because its 60-min window has elapsed.
    await db.update(pendingCheckouts).set({ status: "expired" }).where(eq(pendingCheckouts.id, pendingData.id));
    return error(res, "Checkout session has expired. Please start again.", 401);
  } else if (pendingData.status === "completed" && pendingData.usedAt !== null) {
    // The nonce has already been consumed to issue a JWT. Reject any replay
    // attempt — including requests made long after checkout finished — so that
    // a leaked or captured checkoutToken cannot serve as a permanent login
    // credential that survives password changes.
    return error(res, "Checkout token has already been used. Please log in normally.", 401);
  }

  try {
    // IMPORTANT: pass `opts` as the *third* argument to subscriptions.retrieve.
    // The 2-arg form `.retrieve(id, opts)` is misinterpreted by stripe-node v22
    // as `(id, params)`, which forwards `stripeAccount` to the Stripe API as a
    // query parameter and 500s with `Received unknown parameter: stripeAccount`.
    // That bug stranded multiple paying customers (greg+4, greg+5) with no
    // local users row — see the recovery notes in this file's history.
    const opts: Stripe.RequestOptions = connectedAccount ? { stripeAccount: connectedAccount } : {};

    const subscription = await stripeClient.subscriptions.retrieve(subscriptionId, undefined, opts);

    if (subscription.status !== "active" && subscription.status !== "trialing") {
      return error(res, "Subscription is not active. Payment may have failed.", 400);
    }

    if (pendingData) {
      if (pendingData.stripeSubscriptionId !== subscriptionId) {
        return error(res, "Subscription mismatch", 403);
      }

      let provisionedUserId: number;
      try {
        const xff = req.headers["x-forwarded-for"];
        const xffStr = Array.isArray(xff) ? xff[0] : xff;
        const clientIp = xffStr?.split(",")[0]?.trim() || req.socket.remoteAddress || null;
        const result = await provisionUserFromPendingCheckout(
          pendingData,
          stripeClient,
          opts,
          req.log,
          clientIp,
        );
        provisionedUserId = result.userId;
      } catch (e: any) {
        // The helper failing on the new-account path is the most
        // dangerous failure mode in the whole billing surface: Stripe
        // has already taken the customer's money but we have no local
        // user record. Log the full exception so we can diagnose
        // without a redeploy, and surface a 409 specifically for the
        // "email already taken" race so the client can redirect to
        // login instead of showing a generic error.
        req.log.error(
          {
            err: e,
            pendingId: pendingData.id,
            subscriptionId,
            stripeCustomerId: pendingData.stripeCustomerId,
            message: e?.message,
            stack: e?.stack,
            stripeCode: e?.code,
            stripeType: e?.type,
            stripeRequestId: e?.requestId,
            stripeStatusCode: e?.statusCode,
          },
          "checkout-confirm: provisionUserFromPendingCheckout threw",
        );
        if (typeof e?.message === "string"
            && e.message.includes("a user with that email exists but is linked")) {
          return error(
            res,
            "An account with this email was created while checkout was in progress. Please log in and subscribe from your billing page.",
            409,
          );
        }
        // Mark this 500 as `retryable` so the client can poll instead of
        // showing a generic error: the Stripe webhook backstop is racing
        // us to provision the user from this same pending row, and a
        // retry within ~30s will usually succeed.
        return error(res, "Confirmation failed. Please contact support.", 500, { retryable: true });
      }

      const [user] = await db.select().from(users).where(eq(users.id, provisionedUserId));
      if (!user) {
        req.log.error(
          { userId: provisionedUserId, pendingId: pendingData.id },
          "checkout-confirm: user vanished after provisioning",
        );
        return error(res, "Confirmation failed. Please contact support.", 500, { retryable: true });
      }
      // Atomically mark the nonce as consumed before issuing the JWT.
      // The WHERE clause includes `used_at IS NULL` so that only one concurrent
      // call can "win" and stamp the row. If another request raced us and already
      // set usedAt, the UPDATE returns zero rows and we reject with 401.
      const consumed = await db.update(pendingCheckouts)
        .set({ usedAt: new Date() })
        .where(and(eq(pendingCheckouts.id, pendingData.id), isNull(pendingCheckouts.usedAt)))
        .returning({ id: pendingCheckouts.id });
      if (consumed.length === 0) {
        // Another concurrent request already consumed the nonce. Reject this
        // one to prevent double-issuance.
        return error(res, "Checkout token has already been used. Please log in normally.", 401);
      }
      const token = signToken({
        userId: user.id,
        email: user.email,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
      });
      ok(res, { token });
      return;
    }

    const userId = existingUserPayload!.userId;
    const subMeta = subscription.metadata;
    if (String(subMeta?.userId) !== String(userId)) {
      return error(res, "Subscription does not belong to this user", 403);
    }

    const planId = parseInt(subMeta?.planId || "0");
    const interval = subMeta?.interval || "monthly";
    const customerId = typeof subscription.customer === "string" ? subscription.customer : "";

    if (!planId) return error(res, "Invalid subscription metadata", 400);

    await syncSubscription(userId, planId, {
      source: "stripe",
      status: "active",
      billingInterval: interval,
      stripeSubscriptionId: subscriptionId,
      stripeCustomerId: customerId,
    });
    await assignPurchaseRoles(userId, planId);

    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user) return error(res, "User not found", 404);

    const token = signToken({ userId: user.id, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword });
    ok(res, { token });
  } catch (e: any) {
    // Without this log we lose the actual Stripe / DB error and only see
    // "Confirmation failed" in deployment logs, which makes prod incidents
    // (e.g. account misconfig, API-version drift, FK violation) impossible
    // to diagnose without a redeploy.
    req.log.error(
      {
        err: e,
        message: e?.message,
        stack: e?.stack,
        stripeCode: e?.code,
        stripeType: e?.type,
        stripeRequestId: e?.requestId,
        stripeStatusCode: e?.statusCode,
        subscriptionId,
      },
      "checkout-confirm: outer handler threw",
    );
    // Most outer-handler failures here are transient (Stripe API blip,
    // DB hiccup) — Stripe still has the customer's money and the webhook
    // backstop will provision the user shortly. Mark retryable so the
    // client polls instead of showing a generic error.
    error(res, "Confirmation failed. Please contact support.", 500, { retryable: true });
  }
});

// --- RevenueCat IAP ---

const RC_ENTITLEMENT = "membership";
const RC_API_BASE = "https://api.revenuecat.com/v2";

function isRevenueCatConfigured(): boolean {
  return !!process.env.REVENUECAT_SECRET_API_KEY && !!process.env.REVENUECAT_PROJECT_ID;
}

// The RevenueCat appUserId is derived server-side from the authenticated user's
// numeric ID (as a string). The client SDK must call Purchases.logIn(String(userId))
// so that the RC customer record is keyed by the same value.
function rcAppUserId(userId: number): string {
  return String(userId);
}

async function getRevenueCatEntitlement(appUserId: string): Promise<{
  isActive: boolean;
  expiresDate?: number | null;
  productIdentifier?: string;
} | null> {
  const apiKey = process.env.REVENUECAT_SECRET_API_KEY;
  const projectId = process.env.REVENUECAT_PROJECT_ID;
  if (!apiKey || !projectId) return null;

  const url = `${RC_API_BASE}/projects/${projectId}/customers/${encodeURIComponent(appUserId)}/active_entitlements`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!resp.ok) {
    const body = await resp.text();
    console.error("[RevenueCat] getActiveEntitlements failed:", resp.status, body);
    return null;
  }

  const data = await resp.json() as any;
  const items: any[] = data?.items ?? [];
  const now = Date.now();

  const activeItem = items.find((item: any) =>
    item.expires_at == null || item.expires_at > now
  );

  console.log("[RevenueCat] active_entitlements for", appUserId, "items:", items.length, "activeItem:", !!activeItem);

  if (!activeItem) {
    return { isActive: false };
  }

  return {
    isActive: true,
    expiresDate: activeItem.expires_at ?? null,
    productIdentifier: activeItem.product_identifier,
  };
}

// The appUserId is NOT accepted from the client. It is always derived from the
// authenticated user's ID so there is no way for a user to claim another user's
// RevenueCat entitlement.
router.post("/billing/iap/revenuecat/verify", requireAuth, async (req, res) => {
  if (!isRevenueCatConfigured()) {
    return error(res, "RevenueCat IAP verification is not configured", 503);
  }

  const userId: number = (req as any).user.userId;
  const appUserId = rcAppUserId(userId);

  try {
    const entitlement = await getRevenueCatEntitlement(appUserId);

    if (!entitlement) {
      return error(res, "Failed to fetch entitlement from RevenueCat", 502);
    }

    if (!entitlement.isActive) {
      return error(res, "RevenueCat membership entitlement is not active", 403);
    }

    if (entitlement.expiresDate && entitlement.expiresDate < Date.now()) {
      return error(res, "Subscription has expired", 403);
    }

    const plans = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));
    const plan = plans.find(p => p.appleProductIdMonthly === entitlement.productIdentifier || p.appleProductIdAnnual === entitlement.productIdentifier) ?? plans[0];
    if (!plan) {
      return error(res, "No active subscription plan found", 404);
    }
    const billingInterval = plan.appleProductIdAnnual === entitlement.productIdentifier ? "annual" : "monthly";

    await syncSubscription(userId, plan.id, {
      source: "revenuecat",
      status: "active",
      billingInterval,
      currentPeriodEnd: entitlement.expiresDate ? new Date(entitlement.expiresDate) : undefined,
    });

    await assignPurchaseRoles(userId, plan.id);
    invalidateSubscriptionGateCache(userId);

    ok(res, {
      planId: plan.id,
      planName: plan.name,
      billingInterval,
      status: "active",
    });
  } catch (e: any) {
    console.error("[RevenueCat] verify error:", e);
    error(res, e.message || "Failed to verify RevenueCat purchase", 500);
  }
});

// IAP state machine — used by the RevenueCat webhook to update subscription rows.
type IapTransitionKind = "renewed" | "grace_period" | "billing_retry" | "expired" | "refunded" | "cancelled_pending" | "active";

interface IapTransition {
  status: "active" | "cancelled";
  inBillingRetry: boolean;
  stampCancelledAt: boolean;
  clearCancelledAt: boolean;
  revokeEntitlements: boolean;
  revokeRoles: boolean;
  assignRoles: boolean;
}

function mapIapStatus(kind: IapTransitionKind): IapTransition {
  switch (kind) {
    case "renewed":
    case "active":
      return { status: "active", inBillingRetry: false, stampCancelledAt: false, clearCancelledAt: true, revokeEntitlements: false, revokeRoles: false, assignRoles: true };
    case "grace_period":
    case "billing_retry":
      return { status: "active", inBillingRetry: true, stampCancelledAt: false, clearCancelledAt: false, revokeEntitlements: false, revokeRoles: false, assignRoles: false };
    case "cancelled_pending":
      return { status: "active", inBillingRetry: false, stampCancelledAt: true, clearCancelledAt: false, revokeEntitlements: false, revokeRoles: false, assignRoles: false };
    case "expired":
    case "refunded":
      return { status: "cancelled", inBillingRetry: false, stampCancelledAt: true, clearCancelledAt: false, revokeEntitlements: true, revokeRoles: true, assignRoles: false };
  }
}

async function applyIapStateChange(
  subRow: typeof userSubscriptions.$inferSelect,
  kind: IapTransitionKind,
  expiryMs?: number | null,
): Promise<{ status: string; subscriptionId: number }> {
  const t = mapIapStatus(kind);

  const updates: Partial<typeof userSubscriptions.$inferInsert> = {
    status: t.status,
    inBillingRetry: t.inBillingRetry,
  };
  if (typeof expiryMs === "number" && !Number.isNaN(expiryMs)) {
    updates.currentPeriodEnd = new Date(expiryMs);
  }
  if (t.stampCancelledAt) {
    updates.cancelledAt = new Date();
  } else if (t.clearCancelledAt) {
    updates.cancelledAt = null;
  }

  await db.update(userSubscriptions)
    .set(updates)
    .where(eq(userSubscriptions.id, subRow.id));

  if (t.revokeEntitlements) {
    await syncEntitlements(subRow.userId, subRow.planId, "free");
  } else {
    await syncEntitlements(subRow.userId, subRow.planId, subRow.source);
  }
  if (t.revokeRoles) {
    await deactivatePurchaseRoles(subRow.userId);
  }
  if (t.assignRoles) {
    await assignPurchaseRoles(subRow.userId, subRow.planId);
  }

  invalidateSubscriptionGateCache(subRow.userId);

  return { status: t.status, subscriptionId: subRow.id };
}

router.post("/billing/iap/revenuecat/webhook", async (req, res) => {
  const webhookSecret = process.env.REVENUECAT_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("[RevenueCat webhook] REVENUECAT_WEBHOOK_SECRET not set");
    return res.status(503).json({ error: "Webhook not configured" });
  }

  const authHeader = req.headers["authorization"] as string | undefined;
  const providedSecret = authHeader?.replace(/^Bearer\s+/i, "").trim();
  if (providedSecret !== webhookSecret) {
    return res.status(401).json({ error: "Invalid webhook secret" });
  }

  const event = req.body?.event;
  if (!event) return res.status(400).json({ error: "Missing event" });

  const eventType: string = event.type ?? "";
  // RevenueCat sends app_user_id as the string we assigned at login time.
  // For this app that is always String(userId) — see rcAppUserId().
  const appUserId: string = event.app_user_id ?? event.original_app_user_id ?? "";
  const expiresDateMs: number | null = event.expiration_at_ms ?? null;

  console.log(`[RevenueCat webhook] type=${eventType} appUserId=${appUserId}`);

  try {
    if (!appUserId) {
      return res.json({ received: true, skipped: "no appUserId" });
    }

    // appUserId is always String(userId) — parse it to get the numeric user ID.
    // If it is not a valid integer (e.g. anonymous RC ID from before migration),
    // log and skip rather than touching any subscription row.
    const numericUserId = parseInt(appUserId, 10);
    if (isNaN(numericUserId) || String(numericUserId) !== appUserId) {
      console.warn(`[RevenueCat webhook] appUserId="${appUserId}" is not a canonical userId string — skipping`);
      return res.json({ received: true, skipped: "unrecognized appUserId format" });
    }

    // Constrain lookup to source='revenuecat' so we never mutate Stripe rows.
    const [subRow] = await db.select().from(userSubscriptions)
      .where(and(eq(userSubscriptions.userId, numericUserId), eq(userSubscriptions.source, "revenuecat")))
      .limit(1);

    if (!subRow) {
      console.warn(`[RevenueCat webhook] No revenuecat subscription found for userId=${numericUserId}`);
      return res.json({ received: true, skipped: "no matching subscription" });
    }

    let kind: IapTransitionKind | null = null;
    switch (eventType) {
      case "INITIAL_PURCHASE":
      case "RENEWAL":
      case "UNCANCELLATION":
        kind = "renewed";
        break;
      case "CANCELLATION":
        kind = event.cancel_reason === "UNSUBSCRIBE" ? "cancelled_pending" : "expired";
        break;
      case "EXPIRATION":
        kind = "expired";
        break;
      case "BILLING_ISSUE":
        kind = "billing_retry";
        break;
    }

    if (!kind) {
      return res.json({ received: true, skipped: `unhandled event type: ${eventType}` });
    }

    await applyIapStateChange(subRow, kind, expiresDateMs);
    res.json({ received: true, applied: kind });
  } catch (e: any) {
    console.error("[RevenueCat webhook] error:", e);
    res.status(500).json({ received: false, error: e.message });
  }
});


// --- Admin: IAP health (RevenueCat) ---
router.get("/admin/iap/health", requireAuth, requireRole("admin"), async (_req, res) => {
  const rcConfigured = isRevenueCatConfigured();

  let rcStatus: { reachable: boolean; error?: string } = { reachable: false };
  if (rcConfigured) {
    try {
      const projectId = process.env.REVENUECAT_PROJECT_ID!;
      const apiKey = process.env.REVENUECAT_SECRET_API_KEY!;
      const r = await fetch(`https://api.revenuecat.com/v2/projects/${projectId}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      rcStatus = { reachable: r.ok };
      if (!r.ok) rcStatus.error = `HTTP ${r.status}`;
    } catch (e: any) {
      rcStatus = { reachable: false, error: e.message };
    }
  }

  const recent = await db.select().from(iapWebhookEvents)
    .orderBy(desc(iapWebhookEvents.receivedAt))
    .limit(20);

  const totals = await db.execute<{ platform: string; total: number; errors: number }>(sql`
    SELECT platform,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE error_message IS NOT NULL)::int AS errors
      FROM iap_webhook_events
     WHERE received_at > NOW() - INTERVAL '30 days'
     GROUP BY platform
  `);

  ok(res, {
    revenuecat: {
      configured: rcConfigured,
      ...rcStatus,
      projectId: process.env.REVENUECAT_PROJECT_ID || null,
    },
    totalsLast30Days: totals.rows,
    recent: recent.map(r => ({
      id: r.id,
      platform: r.platform,
      eventId: r.eventId,
      notificationType: r.notificationType,
      userId: r.userId,
      subscriptionId: r.subscriptionId,
      appliedStatus: r.appliedStatus,
      errorMessage: r.errorMessage,
      receivedAt: r.receivedAt,
    })),
  });
});

// --- Helper: Sync Subscription + Entitlements ---

async function syncSubscription(userId: number, planId: number, data: {
  source: string;
  status: string;
  billingInterval: string;
  stripeSubscriptionId?: string;
  stripeCustomerId?: string;
  appleOriginalTransactionId?: string;
  googleOrderId?: string;
  googlePurchaseToken?: string;
  // Optional real period boundaries from the source-of-truth event/object
  // (Stripe subscription, Apple/Google receipt). When provided we use them
  // verbatim; otherwise fall back to a calculated +30/+365 day estimate
  // so callers without exact dates still produce a usable row.
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
}) {
  const [existing] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));

  // If syncing into an active state via a non-webhook path (e.g., client
  // verify after a successful renewal), make sure any stale billing-retry
  // flag is cleared so the renewal-failure banner disappears.
  const clearRetry = data.status === "active" ? { inBillingRetry: false } : {};

  const { currentPeriodStart: providedStart, currentPeriodEnd: providedEnd, ...persistData } = data;
  const periodStart = providedStart ?? new Date();
  const periodEnd = providedEnd ?? new Date(Date.now() + (data.billingInterval === "annual" ? 365 : 30) * 86400000);

  if (existing) {
    await db.update(userSubscriptions).set({
      planId,
      ...persistData,
      ...clearRetry,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    }).where(eq(userSubscriptions.id, existing.id));
  } else {
    await db.insert(userSubscriptions).values({
      userId,
      planId,
      ...persistData,
      ...clearRetry,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    });
  }

  await syncEntitlements(userId, planId, data.source);

  // Hard subscription gate (Task #259): the moment a user enters an
  // entitled state, flip their signup_status to 'active' so the
  // 7-day pending_payment sweep stops considering them and the
  // gate middleware unblocks them on the next request. Idempotent —
  // calling on an already-'active' row is a no-op UPDATE. Centralising
  // this here covers ALL paid paths (Stripe webhook, native confirm,
  // Apple IAP verify, Google IAP verify) without instrumenting each
  // callsite. We always invalidate the gate cache so non-entitled state
  // changes (cancelled / past_due / etc.) are reflected too.
  if (data.status === "active" || data.status === "trialing") {
    await markUserSignupActive(userId);
  } else {
    invalidateSubscriptionGateCache(userId);
  }
}

async function syncEntitlements(userId: number, planId: number, source: string) {
  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, planId));

  const planLevel = source === "free" ? "free" : (plan?.name || "free");
  const features = source === "free" ? {} : { premium: true };
  const limits = source === "free" ? {} : (plan?.limits || {});
  const expiresAt = source === "free" ? null : new Date(Date.now() + 365 * 86400000);

  const [existing] = await db.select().from(userEntitlements).where(eq(userEntitlements.userId, userId));

  if (existing) {
    await db.update(userEntitlements).set({
      planLevel,
      features,
      limits,
      source,
      expiresAt,
      updatedAt: new Date(),
    }).where(eq(userEntitlements.id, existing.id));
  } else {
    await db.insert(userEntitlements).values({
      userId,
      planLevel,
      features,
      limits,
      source,
      expiresAt,
      updatedAt: new Date(),
    });
  }
}

async function assignPurchaseRoles(userId: number, planId: number) {
  const [plan] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
  if (!plan) return;

  const roleIdsToAssign = new Set<number>();

  if (plan.assignedRoleIds && plan.assignedRoleIds.length > 0) {
    for (const rid of plan.assignedRoleIds) roleIdsToAssign.add(rid);
  }

  if (plan.stripeProductId) {
    const legacyRoles = await db.select().from(memberRoles).where(
      and(
        eq(memberRoles.autoAssignOnPurchase, true),
        eq(memberRoles.isActive, true),
      )
    );
    for (const r of legacyRoles) {
      if (r.purchaseProductIds && r.purchaseProductIds.includes(plan.stripeProductId!)) {
        roleIdsToAssign.add(r.id);
      }
    }
  }

  if (roleIdsToAssign.size === 0) return;

  const activeRoles = await db.select().from(memberRoles).where(eq(memberRoles.isActive, true));
  const activeRoleIds = new Set(activeRoles.map(r => r.id));

  for (const roleId of roleIdsToAssign) {
    if (!activeRoleIds.has(roleId)) continue;

    const [existing] = await db.select().from(userRoleAssignments).where(
      and(
        eq(userRoleAssignments.userId, userId),
        eq(userRoleAssignments.roleId, roleId),
      )
    ).limit(1);

    if (existing) {
      if (!existing.isActive) {
        await db.update(userRoleAssignments).set({ isActive: true, assignedBy: "purchase" }).where(eq(userRoleAssignments.id, existing.id));
        await db.insert(roleAuditLog).values({
          roleId,
          userId,
          action: "assigned",
          metadata: { source: "purchase", planId, reactivated: true },
        });
      }
    } else {
      await db.insert(userRoleAssignments).values({
        userId,
        roleId,
        assignedBy: "purchase",
      });
      await db.insert(roleAuditLog).values({
        roleId,
        userId,
        action: "assigned",
        metadata: { source: "purchase", planId },
      });
    }
  }
}

// --- Pending-checkout provisioning (Task #259 follow-up) ---
//
// The new-account checkout path (POST /billing/checkout-intent for an
// unauthenticated visitor) creates a Stripe customer + subscription
// BEFORE the local user row exists, persisting the credentials the
// visitor typed in `pending_checkouts` keyed by the subscription nonce.
//
// The user row is then created from that pending row in two places:
//   1. POST /billing/checkout-confirm — the happy path, called by the
//      browser as soon as Stripe.confirmPayment() resolves.
//   2. The Stripe webhook (customer.subscription.updated and
//      invoice.payment_succeeded) — the safety net for when the
//      confirm call from the browser never lands (network drop,
//      tab closed, server 500). Without this backstop, a paying
//      customer can end up with money taken and no account.
//
// Both call sites must produce the same outcome, so the actual work
// lives in `provisionUserFromPendingCheckout` and is fully idempotent:
// if the user already exists for this checkout, it returns
// {created:false} without re-touching Stripe or the DB.
type PendingCheckoutRow = typeof pendingCheckouts.$inferSelect;
type ProvisionLogger = {
  info: (...args: any[]) => void;
  warn: (...args: any[]) => void;
  error: (...args: any[]) => void;
};

// Resolve whether a user already exists for this pending checkout.
// Returns:
//   { kind: "linked", userId } — user exists AND is unambiguously the
//        one provisioned from this pending row. Caller returns idempotently.
//   { kind: "conflict" }       — user with this email exists but is linked
//        to a DIFFERENT Stripe customer/subscription. Caller MUST surface
//        instead of silently linking the new payment to someone else.
//   { kind: "absent" }         — no user with this email; safe to insert.
async function resolvePendingCheckoutUser(
  pendingData: PendingCheckoutRow,
): Promise<{ kind: "linked"; userId: number } | { kind: "conflict" } | { kind: "absent" }> {
  const [existingUser] = await db.select().from(users)
    .where(eq(users.email, pendingData.email)).limit(1);
  if (!existingUser) return { kind: "absent" };

  const [existingSub] = await db.select().from(userSubscriptions)
    .where(eq(userSubscriptions.userId, existingUser.id)).limit(1);

  const linkedToThisCheckout =
    existingSub?.stripeCustomerId === pendingData.stripeCustomerId
    || (!!existingSub?.stripeSubscriptionId
        && existingSub.stripeSubscriptionId === pendingData.stripeSubscriptionId);

  if (linkedToThisCheckout) return { kind: "linked", userId: existingUser.id };
  return { kind: "conflict" };
}

async function provisionUserFromPendingCheckout(
  pendingData: PendingCheckoutRow,
  stripeClient: any,
  opts: Stripe.RequestOptions,
  log: ProvisionLogger,
  clientIp: string | null = null,
): Promise<{ userId: number; created: boolean }> {
  // Pull the real Stripe period boundaries up-front so the user_subscriptions
  // row stores the actual renewal date instead of the +30/+365-day estimate
  // syncSubscription would otherwise compute. Non-fatal if Stripe is briefly
  // unreachable — we just fall back to the estimate.
  let stripePeriodStart: Date | undefined;
  let stripePeriodEnd: Date | undefined;
  try {
    // 3-arg form required for stripe-node v22; see comment in /checkout-confirm
    // handler. The 2-arg `(id, opts)` form misroutes `stripeAccount` into the
    // params slot and Stripe rejects with `Received unknown parameter`.
    const sub = await stripeClient.subscriptions.retrieve(
      pendingData.stripeSubscriptionId,
      undefined,
      opts,
    );
    if (typeof sub?.current_period_start === "number") {
      stripePeriodStart = new Date(sub.current_period_start * 1000);
    }
    if (typeof sub?.current_period_end === "number") {
      stripePeriodEnd = new Date(sub.current_period_end * 1000);
    }
  } catch (periodErr: any) {
    log.warn(
      { err: periodErr, pendingId: pendingData.id },
      "provisionUserFromPendingCheckout: could not retrieve subscription for period dates; using estimated values",
    );
  }

  // First idempotency check (cheap path).
  const initial = await resolvePendingCheckoutUser(pendingData);
  if (initial.kind === "linked") {
    if (pendingData.status !== "completed") {
      await db.update(pendingCheckouts)
        .set({ status: "completed" })
        .where(eq(pendingCheckouts.id, pendingData.id));
    }
    log.info(
      { userId: initial.userId, pendingId: pendingData.id },
      "provisionUserFromPendingCheckout: already provisioned (idempotent return)",
    );
    return { userId: initial.userId, created: false };
  }
  if (initial.kind === "conflict") {
    throw new Error(
      `pending_checkouts row ${pendingData.id} for ${pendingData.email} cannot be ` +
      `provisioned: a user with that email exists but is linked to a different ` +
      `Stripe customer/subscription`,
    );
  }

  // Generate a non-colliding username, falling back to a random id if
  // the local-part of the email collides 10x.
  const baseUsername = pendingData.email.split("@")[0];
  let username = baseUsername;
  let attempts = 0;
  while (attempts < 10) {
    const [collision] = await db.select({ id: users.id }).from(users)
      .where(eq(users.username, username)).limit(1);
    if (!collision) break;
    username = `${baseUsername}${Math.floor(Math.random() * 99999)}`;
    attempts++;
  }
  if (attempts >= 10) {
    username = `user_${generateId()}`;
  }

  // INSERT users with race-aware error handling. The only realistic race
  // here is the sibling caller (e.g. webhook backstop firing while
  // /checkout-confirm is mid-flight) — both pass the cheap `existingUser`
  // check, then both try to INSERT. PostgreSQL's UNIQUE constraint on
  // users.email serializes them: one wins, the other gets SQLSTATE 23505.
  // We catch that, re-resolve, and treat it as if we had found the user
  // pre-existing on the cheap path.
  let newUser: typeof users.$inferSelect;
  try {
    [newUser] = await db.insert(users).values({
      email: pendingData.email,
      username,
      passwordHash: pendingData.passwordHash,
      firstName: pendingData.firstName || null,
      lastName: pendingData.lastName || null,
      role: "member",
    }).returning();
  } catch (insertErr: any) {
    const isUniqueViolation = insertErr?.code === "23505"
      || /duplicate key value/i.test(String(insertErr?.message ?? ""));
    if (!isUniqueViolation) throw insertErr;

    log.info(
      { pendingId: pendingData.id, email: pendingData.email },
      "provisionUserFromPendingCheckout: lost race on users.email INSERT; resolving idempotently",
    );
    const resolved = await resolvePendingCheckoutUser(pendingData);
    if (resolved.kind === "linked") {
      if (pendingData.status !== "completed") {
        await db.update(pendingCheckouts)
          .set({ status: "completed" })
          .where(eq(pendingCheckouts.id, pendingData.id));
      }
      return { userId: resolved.userId, created: false };
    }
    if (resolved.kind === "conflict") {
      throw new Error(
        `pending_checkouts row ${pendingData.id} for ${pendingData.email} cannot be ` +
        `provisioned: a user with that email exists but is linked to a different ` +
        `Stripe customer/subscription`,
      );
    }
    // Race winner created the user but hasn't yet linked the
    // user_subscriptions row. Re-throw so the webhook handler logs +
    // 200s (Stripe will redeliver later events that will pass the
    // idempotent linked-check) and /checkout-confirm 500s — the user
    // can retry the call and pick up the linked row on the next attempt.
    throw new Error(
      `pending_checkouts row ${pendingData.id} for ${pendingData.email}: race detected — ` +
      `another caller created the user but has not yet linked the subscription. Retry shortly.`,
    );
  }

  await db.insert(userProfiles).values({ userId: newUser.id });

  // Record acceptance of the three required legal documents. Web
  // checkout persists the agreed version onto pending_checkouts; for
  // legacy in-flight rows we fall back to the currently-published
  // version. onConflictDoNothing keeps this safe across webhook
  // retries (unique index on (user_id, kind, version)).
  try {
    const wanted: Array<{ kind: "coc" | "terms" | "privacy"; version: string | null }> = [
      { kind: "coc", version: pendingData.acceptedCocVersion ?? null },
      { kind: "terms", version: pendingData.acceptedTermsVersion ?? null },
      { kind: "privacy", version: pendingData.acceptedPrivacyVersion ?? null },
    ];
    const missingKinds = wanted.filter((w) => !w.version).map((w) => w.kind);
    if (missingKinds.length > 0) {
      const currents = await db
        .select({ kind: legalDocumentVersions.kind, version: legalDocumentVersions.version })
        .from(legalDocumentVersions)
        .where(
          and(
            eq(legalDocumentVersions.isCurrent, 1),
            sql`${legalDocumentVersions.kind} IN (${sql.join(
              missingKinds.map((k) => sql`${k}`),
              sql`, `,
            )})`,
          ),
        );
      for (const w of wanted) {
        if (!w.version) {
          const cur = currents.find((c) => c.kind === w.kind);
          if (cur) w.version = cur.version;
        }
      }
    }
    const rows = wanted
      .filter((w): w is { kind: "coc" | "terms" | "privacy"; version: string } => !!w.version)
      .map((w) => ({
        userId: newUser.id,
        kind: w.kind,
        version: w.version,
        ipAddress: clientIp,
      }));
    if (rows.length > 0) {
      await db.insert(legalDocumentAcceptances).values(rows).onConflictDoNothing();
    }
    if (rows.length < 3) {
      log.warn(
        { userId: newUser.id, pendingId: pendingData.id, recorded: rows.length },
        "provisionUserFromPendingCheckout: could not record all 3 legal acceptances (missing published version?)",
      );
    }
  } catch (acceptErr) {
    // Don't block provisioning; the CoC gate re-prompts as a backstop.
    log.warn(
      { err: acceptErr, userId: newUser.id, pendingId: pendingData.id },
      "provisionUserFromPendingCheckout: failed to record legal acceptances; user will be re-prompted on first login",
    );
  }

  // Backfill the now-known userId onto the Stripe customer + subscription
  // metadata so downstream webhooks (which have no JWT context) can
  // resolve the row by metadata.userId without falling back to email.
  await stripeClient.customers.update(pendingData.stripeCustomerId, {
    metadata: { userId: String(newUser.id) },
  }, opts);
  await stripeClient.subscriptions.update(pendingData.stripeSubscriptionId, {
    metadata: {
      userId: String(newUser.id),
      planId: String(pendingData.planId),
      interval: pendingData.billingInterval,
    },
  }, opts);

  await syncSubscription(newUser.id, pendingData.planId, {
    source: "stripe",
    status: "active",
    billingInterval: pendingData.billingInterval,
    stripeSubscriptionId: pendingData.stripeSubscriptionId,
    stripeCustomerId: pendingData.stripeCustomerId,
    currentPeriodStart: stripePeriodStart,
    currentPeriodEnd: stripePeriodEnd,
  });
  await assignPurchaseRoles(newUser.id, pendingData.planId);

  await db.update(pendingCheckouts)
    .set({ status: "completed" })
    .where(eq(pendingCheckouts.id, pendingData.id));

  log.info(
    { userId: newUser.id, pendingId: pendingData.id, email: pendingData.email },
    "provisionUserFromPendingCheckout: created user from pending checkout",
  );
  return { userId: newUser.id, created: true };
}

// Webhook safety net: if a Stripe event arrives for a subscription whose
// pending checkout never confirmed (browser crashed, network blip, the
// /checkout-confirm endpoint 500'd), look the row up by
// stripe_subscription_id and provision the user from it.
//
// Logs and swallows errors — the webhook itself MUST still 200 so Stripe
// doesn't put us in retry hell, and recovery failures need visibility
// without breaking unrelated event handling for other customers.
async function tryRecoverFromPendingCheckout(
  stripeSubscriptionId: string | null | undefined,
  stripeClient: any,
  opts: Stripe.RequestOptions,
  log: ProvisionLogger,
): Promise<void> {
  if (!stripeSubscriptionId) return;

  const [pending] = await db.select().from(pendingCheckouts)
    .where(eq(pendingCheckouts.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1);
  if (!pending) return;
  if (pending.status === "completed") return;

  log.info(
    { pendingId: pending.id, email: pending.email, stripeSubscriptionId },
    "webhook backstop: recovering stranded checkout from pending_checkouts",
  );
  try {
    const result = await provisionUserFromPendingCheckout(pending, stripeClient, opts, log);
    log.info(
      { pendingId: pending.id, userId: result.userId, created: result.created },
      "webhook backstop: recovery succeeded",
    );
  } catch (e: any) {
    log.error(
      {
        err: e,
        pendingId: pending.id,
        stripeSubscriptionId,
        message: e?.message,
        stack: e?.stack,
      },
      "webhook backstop: recovery failed (webhook still returns 200; admin must intervene)",
    );
  }
}

// Assigns roles to a user based on a product's Stripe price ID matching role purchaseProductIds
async function assignProductPurchaseRoles(userId: number, stripePriceId: string) {
  const roles = await db.select().from(memberRoles).where(
    and(
      eq(memberRoles.autoAssignOnPurchase, true),
      eq(memberRoles.isActive, true),
    )
  );

  const matchingRoles = roles.filter((r) =>
    r.purchaseProductIds && r.purchaseProductIds.includes(stripePriceId)
  );

  for (const role of matchingRoles) {
    const [existing] = await db.select().from(userRoleAssignments).where(
      and(
        eq(userRoleAssignments.userId, userId),
        eq(userRoleAssignments.roleId, role.id),
      )
    ).limit(1);

    if (existing) {
      if (!existing.isActive) {
        await db.update(userRoleAssignments).set({ isActive: true, assignedBy: "purchase" }).where(eq(userRoleAssignments.id, existing.id));
        await db.insert(roleAuditLog).values({
          roleId: role.id,
          userId,
          action: "assigned",
          metadata: { source: "product_purchase", stripePriceId, reactivated: true },
        });
      }
    } else {
      await db.insert(userRoleAssignments).values({
        userId,
        roleId: role.id,
        assignedBy: "purchase",
      });
      await db.insert(roleAuditLog).values({
        roleId: role.id,
        userId,
        action: "assigned",
        metadata: { source: "product_purchase", stripePriceId },
      });
    }
  }
}

async function deactivatePurchaseRoles(userId: number) {
  const assignments = await db.select({ id: userRoleAssignments.id, roleId: userRoleAssignments.roleId })
    .from(userRoleAssignments)
    .where(
      and(
        eq(userRoleAssignments.userId, userId),
        eq(userRoleAssignments.assignedBy, "purchase"),
        eq(userRoleAssignments.isActive, true),
      )
    );

  for (const assignment of assignments) {
    await db.update(userRoleAssignments).set({ isActive: false }).where(eq(userRoleAssignments.id, assignment.id));

    await db.insert(roleAuditLog).values({
      roleId: assignment.roleId,
      userId,
      action: "unassigned",
      metadata: { source: "subscription_expired" },
    });
  }
}

export default router;
