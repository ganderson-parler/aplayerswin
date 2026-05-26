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

// --- Apple IAP (App Store Server API v2) ---

function normalizeApplePrivateKey(raw: string): string {
  let v = raw;
  if (v.charCodeAt(0) === 0xfeff) v = v.slice(1);
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  v = v.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
  if (!v.includes("-----BEGIN")) {
    try {
      const decoded = Buffer.from(v.replace(/\s+/g, ""), "base64").toString("utf-8");
      if (decoded.includes("-----BEGIN")) v = decoded;
    } catch {}
  }
  if (!v.includes("-----BEGIN")) {
    const body = v.replace(/\s+/g, "");
    v = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join("\n") ?? body}\n-----END PRIVATE KEY-----\n`;
  }
  // Final: extract header/body/footer, strip ALL whitespace from the base64 body,
  // and rewrap at 64 chars. This handles the case where the secret was pasted as a
  // single-line space-separated string (e.g. "-----BEGIN PRIVATE KEY----- MIGTAG...
  // -----END PRIVATE KEY-----"): the existing regexes above only strip the space
  // immediately after BEGIN and before END — they leave spaces embedded inside the
  // body. jose's importPKCS8 calls atob() which is strict and rejects any whitespace,
  // producing "The string to be decoded is not correctly encoded".
  const pemMatch = v.match(/-----BEGIN ([^-]+)-----\s*([\s\S]+?)\s*-----END [^-]+-----/);
  if (pemMatch) {
    const type = pemMatch[1].trim();
    const body = pemMatch[2].replace(/\s+/g, "");
    const wrapped = body.match(/.{1,64}/g)?.join("\n") ?? body;
    console.warn(
      `[billing] normalizeApplePrivateKey: type="${type}" bodyLen=${body.length} bodyHead=${body.slice(0, 8)}`,
    );
    v = `-----BEGIN ${type}-----\n${wrapped}\n-----END ${type}-----\n`;
  } else {
    console.warn("[billing] normalizeApplePrivateKey: could not extract PEM body — key may be malformed");
  }
  return v;
}

async function generateAppleJWT(): Promise<string> {
  const { SignJWT, importPKCS8 } = await import("jose");
  const keyId = process.env.APPLE_KEY_ID;
  const issuerId = process.env.APPLE_ISSUER_ID;
  const rawKey = process.env.APPLE_PRIVATE_KEY;
  const bundleId = process.env.APPLE_BUNDLE_ID;

  if (!keyId || !issuerId || !rawKey || !bundleId) {
    throw new Error("Apple App Store Server API credentials not fully configured");
  }

  const privateKeyPem = normalizeApplePrivateKey(rawKey);
  const key = await importPKCS8(privateKeyPem, "ES256");

  const jwt = await new SignJWT({
    bid: bundleId,
    aud: "appstoreconnect-v1",
  })
    .setProtectedHeader({ alg: "ES256", kid: keyId, typ: "JWT" })
    .setIssuer(issuerId)
    .setIssuedAt()
    .setExpirationTime("20m")
    .sign(key);

  return jwt;
}

const APPLE_PRODUCTION_API = "https://api.storekit.itunes.apple.com";
const APPLE_SANDBOX_API = "https://api.storekit-sandbox.itunes.apple.com";

// Apple error code returned (sometimes as HTTP 200) when a transaction ID
// belongs to the other environment (sandbox vs production).
const APPLE_TRANSACTION_NOT_FOUND_CODE = 4040010;

function getAppleEnvironment(): "Production" | "Sandbox" {
  const raw = (process.env.APPLE_IAP_ENV || process.env.APPLE_IAP_ENVIRONMENT || "").trim().toLowerCase();
  return raw === "sandbox" ? "Sandbox" : "Production";
}

const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

type AppleVerifyResult = {
  valid: boolean;
  productId?: string;
  originalTransactionId?: string;
  environment?: string;
  expiresDate?: number;
  bundleId?: string;
};

/**
 * Returns true when the Apple API response indicates the transaction belongs
 * to the OTHER environment (sandbox txn hit production, or vice-versa).
 * Apple returns this either as HTTP 404 or as HTTP 200 with errorCode 4040010.
 */
async function isAppleTransactionNotFound(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  if (response.status === 200) return false;
  if (response.headers.get("content-type")?.includes("application/json")) {
    try {
      const body = await response.clone().json() as any;
      if (body?.errorCode === APPLE_TRANSACTION_NOT_FOUND_CODE) return true;
    } catch {
      // ignore parse errors
    }
  }
  return false;
}

/**
 * Attempt to verify a single Apple transaction ID against one base URL.
 * Returns null if the transaction was not found on this environment
 * (caller should retry with the other environment URL).
 */
async function verifyAppleTransactionAtUrl(
  transactionId: string,
  jwt: string,
  baseUrl: string,
): Promise<AppleVerifyResult | null> {
  const response = await fetch(`${baseUrl}/inApps/v1/subscriptions/${transactionId}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });

  if (!response.ok) {
    if (await isAppleTransactionNotFound(response)) return null;
    const errText = await response.text();
    console.error(`Apple API error (${baseUrl}):`, response.status, errText);
    return { valid: false };
  }

  const data = await response.json() as any;

  // errorCode 4040010 can arrive as HTTP 200
  if (data?.errorCode === APPLE_TRANSACTION_NOT_FOUND_CODE) return null;

  if (!data.data || data.data.length === 0) return { valid: false };

  const latestGroup = data.data[0];
  const lastTransactions = latestGroup?.lastTransactions;
  if (!lastTransactions || lastTransactions.length === 0) return { valid: false };

  const latest = lastTransactions[0];
  const signedInfo = latest.signedTransactionInfo;
  if (!signedInfo) return { valid: false };

  const jose = await import("jose");
  const { X509Certificate } = await import("node:crypto");

  const protectedHeader = jose.decodeProtectedHeader(signedInfo);
  const x5c = protectedHeader.x5c;
  if (!x5c || x5c.length === 0) {
    console.error("No x5c certificate chain in JWS header");
    return { valid: false };
  }

  if (x5c.length < 3) {
    console.error("Apple x5c chain must contain at least 3 certificates (leaf, intermediate, root)");
    return { valid: false };
  }

  const certs = x5c.map((b64: string) => new X509Certificate(`-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`));
  const trustedRoot = new X509Certificate(APPLE_ROOT_CA_G3_PEM);

  try {
    const providedRoot = certs[certs.length - 1];
    if (providedRoot.fingerprint256 !== trustedRoot.fingerprint256) {
      console.error("Apple x5c root certificate does not match Apple Root CA - G3");
      return { valid: false };
    }

    for (let i = 0; i < certs.length - 1; i++) {
      const child = certs[i];
      const parent = certs[i + 1];
      if (!child.checkIssued(parent)) {
        console.error(`Apple x5c: cert[${i}] not issued by cert[${i + 1}]`);
        return { valid: false };
      }
      if (!child.verify(parent.publicKey)) {
        console.error(`Apple x5c: cert[${i}] signature not valid against cert[${i + 1}]`);
        return { valid: false };
      }
    }
  } catch (certErr) {
    console.error("Certificate chain validation error:", certErr);
    return { valid: false };
  }

  const leafCertPem = `-----BEGIN CERTIFICATE-----\n${x5c[0]}\n-----END CERTIFICATE-----`;
  const leafKey = await jose.importX509(leafCertPem, "ES256");

  let claims: any;
  try {
    const result = await jose.jwtVerify(signedInfo, leafKey, { algorithms: ["ES256"] });
    claims = result.payload;
  } catch (verifyErr) {
    console.error("Apple JWS signature verification failed:", verifyErr);
    return { valid: false };
  }

  const expectedBundleId = process.env.APPLE_BUNDLE_ID;
  if (expectedBundleId && claims.bundleId !== expectedBundleId) {
    console.error("Bundle ID mismatch:", claims.bundleId, "vs", expectedBundleId);
    return { valid: false };
  }

  return {
    valid: true,
    productId: claims.productId as string,
    originalTransactionId: (claims.originalTransactionId || claims.transactionId) as string,
    environment: claims.environment as string,
    expiresDate: claims.expiresDate ? Number(claims.expiresDate) : undefined,
    bundleId: claims.bundleId as string,
  };
}

/**
 * Verify an Apple transaction ID against the App Store Server API.
 *
 * Strategy:
 *   1. If APPLE_IAP_ENV=sandbox is explicitly set, try sandbox only (dev/test override).
 *   2. Otherwise try production first (fast path for real subscribers).
 *   3. If production returns "not found" (HTTP 404 or errorCode 4040010), automatically
 *      retry against sandbox — this is the path Apple's App Review team takes because
 *      reviewers always purchase with sandbox Apple IDs.
 *
 * Both environments use the same JWS verification so no logic changes are needed there.
 */
async function verifyAppleTransaction(transactionId: string): Promise<AppleVerifyResult> {
  const jwt = await generateAppleJWT();
  const forcedEnv = getAppleEnvironment();

  if (forcedEnv === "Sandbox") {
    console.log(`[Apple IAP] Verifying txn ${transactionId} against Sandbox (forced via env)`);
    const result = await verifyAppleTransactionAtUrl(transactionId, jwt, APPLE_SANDBOX_API);
    return result ?? { valid: false };
  }

  console.log(`[Apple IAP] Verifying txn ${transactionId} against Production`);
  const productionResult = await verifyAppleTransactionAtUrl(transactionId, jwt, APPLE_PRODUCTION_API);

  if (productionResult !== null) {
    if (productionResult.valid) {
      console.log(`[Apple IAP] Verified in Production environment (${productionResult.environment})`);
    }
    return productionResult;
  }

  console.log(`[Apple IAP] Txn ${transactionId} not found in Production — retrying against Sandbox (App Review / sandbox account)`);
  const sandboxResult = await verifyAppleTransactionAtUrl(transactionId, jwt, APPLE_SANDBOX_API);

  if (sandboxResult === null) {
    console.error(`[Apple IAP] Txn ${transactionId} not found in Production or Sandbox — invalid transaction`);
    return { valid: false };
  }

  if (sandboxResult.valid) {
    console.log(`[Apple IAP] Verified in Sandbox environment (${sandboxResult.environment}) — App Review / sandbox purchase`);
  }
  return sandboxResult;
}

function matchPlanByAppleProductId(plans: any[], productId: string): { plan: any; billingInterval: "monthly" | "annual" } | null {
  for (const plan of plans) {
    if (plan.appleProductIdMonthly === productId) return { plan, billingInterval: "monthly" };
    if (plan.appleProductIdAnnual === productId) return { plan, billingInterval: "annual" };
  }
  return null;
}

function matchPlanByGoogleProductId(plans: any[], productId: string): { plan: any; billingInterval: "monthly" | "annual" } | null {
  for (const plan of plans) {
    if (plan.googleProductIdMonthly === productId) return { plan, billingInterval: "monthly" };
    if (plan.googleProductIdAnnual === productId) return { plan, billingInterval: "annual" };
  }
  return null;
}

async function checkTransactionIdempotency(field: "appleOriginalTransactionId" | "googleOrderId" | "googlePurchaseToken", value: string, userId: number): Promise<boolean> {
  const colMap = {
    appleOriginalTransactionId: userSubscriptions.appleOriginalTransactionId,
    googleOrderId: userSubscriptions.googleOrderId,
    googlePurchaseToken: userSubscriptions.googlePurchaseToken,
  };
  const col = colMap[field];
  const [existing] = await db.select({ id: userSubscriptions.id, userId: userSubscriptions.userId })
    .from(userSubscriptions)
    .where(eq(col, value));
  if (existing && existing.userId !== userId) return false;
  return true;
}

function isAppleIapConfigured(): boolean {
  return !!(process.env.APPLE_KEY_ID && process.env.APPLE_ISSUER_ID && process.env.APPLE_PRIVATE_KEY && process.env.APPLE_BUNDLE_ID);
}

const handleAppleIapVerify: import("express").RequestHandler = async (req, res) => {
  const schema = z.object({
    transactionId: z.string().min(1),
    productId: z.string(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid request data");

  if (!isAppleIapConfigured()) {
    return error(res, "Apple IAP verification is not configured. Required: APPLE_KEY_ID, APPLE_ISSUER_ID, APPLE_PRIVATE_KEY, APPLE_BUNDLE_ID", 503);
  }

  const userId = (req as any).user.userId;
  const { transactionId, productId } = parsed.data;

  try {
    const appleResult = await verifyAppleTransaction(transactionId);

    if (!appleResult.valid) {
      return error(res, "Apple transaction verification failed — transaction not found or invalid", 403);
    }

    if (appleResult.productId !== productId) {
      return error(res, `Product ID mismatch: verified product "${appleResult.productId}" does not match claimed "${productId}"`, 403);
    }

    if (appleResult.expiresDate && appleResult.expiresDate < Date.now()) {
      return error(res, "Subscription has expired", 403);
    }

    const originalTxId = appleResult.originalTransactionId!;

    const idempotent = await checkTransactionIdempotency("appleOriginalTransactionId", originalTxId, userId);
    if (!idempotent) {
      return error(res, "This transaction has already been claimed by another account", 409);
    }

    const plans = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));
    const match = matchPlanByAppleProductId(plans, appleResult.productId!);

    if (!match) {
      return error(res, `No plan found matching Apple product ID: ${appleResult.productId}`, 404);
    }

    await syncSubscription(userId, match.plan.id, {
      source: "apple_iap",
      status: "active",
      billingInterval: match.billingInterval,
      appleOriginalTransactionId: originalTxId,
    });

    await assignPurchaseRoles(userId, match.plan.id);

    ok(res, {
      planId: match.plan.id,
      planName: match.plan.name,
      billingInterval: match.billingInterval,
      status: "active",
    });
  } catch (e: any) {
    console.error("Apple IAP verify error:", e);
    error(res, e.message || "Failed to verify Apple IAP purchase", 500);
  }
};

router.post("/billing/iap/verify", requireAuth, handleAppleIapVerify);
router.post("/billing/iap/apple/verify", requireAuth, handleAppleIapVerify);


// --- Google Play IAP ---

async function verifyGooglePlayPurchase(packageName: string, productId: string, purchaseToken: string): Promise<{
  valid: boolean;
  orderId?: string;
  purchaseState?: number;
  expiryTimeMillis?: string;
  autoRenewing?: boolean;
}> {
  const serviceAccountKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!serviceAccountKey) throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY not configured");

  const { GoogleAuth } = await import("google-auth-library");
  const credentials = JSON.parse(serviceAccountKey);

  const auth = new GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/androidpublisher"],
  });

  const client = await auth.getClient();
  const tokenResult = await client.getAccessToken();
  const accessToken = typeof tokenResult === "string" ? tokenResult : tokenResult?.token;

  if (!accessToken) throw new Error("Failed to obtain Google API access token");

  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/purchases/subscriptions/${productId}/tokens/${purchaseToken}`;

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    const errBody = await response.text();
    console.error("Google Play API error:", response.status, errBody);
    return { valid: false };
  }

  const data = await response.json() as any;

  const purchaseState = data.paymentState ?? data.purchaseState;
  if (purchaseState !== 0 && purchaseState !== 1) {
    return { valid: false };
  }

  return {
    valid: true,
    orderId: data.orderId,
    purchaseState,
    expiryTimeMillis: data.expiryTimeMillis,
    autoRenewing: data.autoRenewing,
  };
}

router.post("/billing/iap/google/verify", requireAuth, async (req, res) => {
  const schema = z.object({
    purchaseToken: z.string().min(1),
    productId: z.string(),
    orderId: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid request data");

  const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME;
  const serviceAccountKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

  if (!packageName || !serviceAccountKey) {
    return error(res, "Google Play IAP verification is not configured", 503);
  }

  const userId = (req as any).user.userId;
  const { purchaseToken, productId, orderId } = parsed.data;

  try {
    const googleResult = await verifyGooglePlayPurchase(packageName, productId, purchaseToken);

    if (!googleResult.valid) {
      return error(res, "Google Play purchase verification failed — invalid purchase", 403);
    }

    if (googleResult.expiryTimeMillis && parseInt(googleResult.expiryTimeMillis) < Date.now()) {
      return error(res, "Subscription has expired", 403);
    }

    const tokenIdempotent = await checkTransactionIdempotency("googlePurchaseToken", purchaseToken, userId);
    if (!tokenIdempotent) {
      return error(res, "This purchase has already been claimed by another account", 409);
    }

    const verifiedOrderId = googleResult.orderId || orderId;
    if (verifiedOrderId) {
      const orderIdempotent = await checkTransactionIdempotency("googleOrderId", verifiedOrderId, userId);
      if (!orderIdempotent) {
        return error(res, "This purchase has already been claimed by another account", 409);
      }
    }

    const plans = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));
    const match = matchPlanByGoogleProductId(plans, productId);

    if (!match) {
      return error(res, `No plan found matching Google product ID: ${productId}`, 404);
    }

    await syncSubscription(userId, match.plan.id, {
      source: "google_play",
      status: "active",
      billingInterval: match.billingInterval,
      googleOrderId: verifiedOrderId,
      googlePurchaseToken: purchaseToken,
    });

    await assignPurchaseRoles(userId, match.plan.id);

    ok(res, {
      planId: match.plan.id,
      planName: match.plan.name,
      billingInterval: match.billingInterval,
      status: "active",
    });
  } catch (e: any) {
    console.error("Google Play IAP verify error:", e);
    error(res, e.message || "Failed to verify Google Play purchase", 500);
  }
});

// --- IAP server-to-server notifications (renewal, grace period, expiry) ---

// Cached Google OIDC JWKS for verifying Pub/Sub push identity tokens.
// Lazily initialised on first use.
let googleOidcJwks: ReturnType<typeof import("jose")["createRemoteJWKSet"]> | null = null;
async function verifyGoogleOidcToken(authHeader: string | undefined, expectedAudience: string): Promise<boolean> {
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;
  try {
    const jose = await import("jose");
    if (!googleOidcJwks) {
      googleOidcJwks = jose.createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
    }
    await jose.jwtVerify(token, googleOidcJwks, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: expectedAudience,
    });
    return true;
  } catch (e) {
    console.error("Google Pub/Sub OIDC token verification failed:", e);
    return false;
  }
}

const APPLE_ROOT_CA_G3_PEM_NOTIF = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

// Verifies an Apple JWS payload (App Store Server Notifications, transaction info,
// renewal info) by walking the x5c cert chain up to Apple Root CA G3 and then
// verifying the signature with the leaf certificate's public key.
async function verifyAppleJWS(signedPayload: string): Promise<Record<string, unknown> | null> {
  if (!signedPayload || typeof signedPayload !== "string") return null;
  try {
    const jose = await import("jose");
    const { X509Certificate } = await import("node:crypto");

    const protectedHeader = jose.decodeProtectedHeader(signedPayload);
    const x5c = protectedHeader.x5c as string[] | undefined;
    if (!x5c || x5c.length < 3) return null;

    const certs = x5c.map((b64: string) => new X509Certificate(`-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----`));
    const trustedRoot = new X509Certificate(APPLE_ROOT_CA_G3_PEM_NOTIF);
    if (certs[certs.length - 1].fingerprint256 !== trustedRoot.fingerprint256) return null;
    for (let i = 0; i < certs.length - 1; i++) {
      if (!certs[i].checkIssued(certs[i + 1])) return null;
      if (!certs[i].verify(certs[i + 1].publicKey)) return null;
    }

    const leafKey = await jose.importX509(`-----BEGIN CERTIFICATE-----\n${x5c[0]}\n-----END CERTIFICATE-----`, "ES256");
    const { payload } = await jose.jwtVerify(signedPayload, leafKey, { algorithms: ["ES256"] });
    return payload as Record<string, unknown>;
  } catch (e) {
    console.error("Apple JWS verification failed:", e);
    return null;
  }
}

// Maps an IAP notification kind to a transition for our local subscription row.
// Behaviors:
//  - renewed/active: status=active, clear billing-retry flag, keep entitlements
//  - grace_period/billing_retry: status STAYS active (so plan-gating keeps
//      working — Apple/Google still grant access), set inBillingRetry so the
//      UI surfaces the recovery banner
//  - cancelled_pending: status STAYS active, just stamp cancelledAt — user
//      cancelled future renewals but the current paid period is still valid
//  - expired/refunded: status=cancelled, revoke entitlements + purchase roles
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
      // clearCancelledAt: a successful renewal/restart should wipe any stale
      // "you cancelled" timestamp left over from a previous cancel-then-restart.
      // assignRoles: Apple RECOVERED / Google RECOVERED/RESTARTED bring a user
      // back from a previously revoked state — re-grant purchase roles so the
      // member doesn't have to log out / re-verify on the client.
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
    // Re-affirm entitlements (keeps source = original IAP source).
    await syncEntitlements(subRow.userId, subRow.planId, subRow.source);
  }
  if (t.revokeRoles) {
    await deactivatePurchaseRoles(subRow.userId);
  }
  if (t.assignRoles) {
    await assignPurchaseRoles(subRow.userId, subRow.planId);
  }

  // Task #259: every IAP state transition (renew / grace / billing_retry
  // / expired / refunded …) must bust the subscription gate cache so the
  // client sees the new entitlement immediately on the next request.
  invalidateSubscriptionGateCache(subRow.userId);

  return { status: t.status, subscriptionId: subRow.id };
}

function mapAppleNotification(notificationType: string, subtype?: string): Parameters<typeof mapIapStatus>[0] | null {
  switch (notificationType) {
    case "SUBSCRIBED":
    case "DID_RENEW":
    case "DID_RECOVER":
      // DID_RECOVER fires when a previously-failed renewal succeeds (the user
      // came out of billing retry). Treat it as a renewal so we clear the
      // inBillingRetry flag and re-grant any revoked purchase roles.
      return "renewed";
    case "DID_CHANGE_RENEWAL_STATUS":
      // AUTO_RENEW_DISABLED = user turned off auto-renew (cancellation pending);
      // AUTO_RENEW_ENABLED = user re-enabled it (treat as active/renewed).
      if (subtype === "AUTO_RENEW_DISABLED") return "cancelled_pending";
      return "renewed";
    case "OFFER_REDEEMED":
      return "renewed";
    case "DID_FAIL_TO_RENEW":
      return subtype === "GRACE_PERIOD" ? "grace_period" : "billing_retry";
    case "GRACE_PERIOD_EXPIRED":
    case "EXPIRED":
      return "expired";
    case "REVOKE":
    case "REFUND":
      return "refunded";
    case "DID_CHANGE_RENEWAL_PREF":
      return "active";
    default:
      return null;
  }
}

// 1=RECOVERED, 2=RENEWED, 3=CANCELED (will expire), 4=PURCHASED, 5=ON_HOLD,
// 6=IN_GRACE_PERIOD, 7=RESTARTED, 12=REVOKED, 13=EXPIRED.
function mapGoogleNotification(notificationType: number): Parameters<typeof mapIapStatus>[0] | null {
  switch (notificationType) {
    case 1: case 2: case 4: case 7:
      return "renewed";
    case 6:
      return "grace_period";
    case 5:
      return "billing_retry";
    case 3:
      return "cancelled_pending";
    case 12: case 13:
      return "expired";
    default:
      return null;
  }
}

// --- Apple App Store Server Notifications v2 ---
// Apple POSTs { signedPayload } as a JWS. We verify, decode, then map.
router.post("/billing/iap/apple/notifications", async (req, res) => {
  // Malformed/unverifiable requests return 4xx (Apple will not retry those —
  // they indicate a configuration or attacker problem, not a transient issue).
  // Once verified, we 200 even if downstream processing failed; the failure is
  // recorded in iapWebhookEvents for the admin health view so we don't get
  // stuck in an Apple retry loop on bugs we can only fix server-side.
  const signedPayload: string = req.body?.signedPayload;
  if (!signedPayload) return res.status(400).json({ error: "Missing signedPayload" });

  const payload = await verifyAppleJWS(signedPayload);
  if (!payload) {
    await db.insert(iapWebhookEvents).values({
      platform: "apple",
      eventId: `apple_invalid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      errorMessage: "JWS verification failed",
    }).onConflictDoNothing();
    return res.status(401).json({ error: "Invalid signature" });
  }

  const notificationType = String(payload.notificationType ?? "");
  const subtype = typeof payload.subtype === "string" ? payload.subtype : undefined;
  const notificationUUID = typeof payload.notificationUUID === "string"
    ? payload.notificationUUID
    : `apple_${notificationType}_${Date.now()}`;

  // Atomic idempotency: reserve the row first. If a concurrent request raced us,
  // ON CONFLICT DO NOTHING returns no rows and we exit without re-processing.
  const reserved = await db.insert(iapWebhookEvents).values({
    platform: "apple",
    eventId: notificationUUID,
    notificationType,
    notificationSubtype: subtype || null,
    rawPayload: payload,
  }).onConflictDoNothing().returning({ id: iapWebhookEvents.id });
  if (reserved.length === 0) return res.json({ received: true, duplicate: true });
  const reservedId = reserved[0].id;

  let appliedStatus: string | null = null;
  let userId: number | null = null;
  let subscriptionRowId: number | null = null;
  let errorMessage: string | null = null;
  // transientFailure = an *unexpected* error during processing (DB outage,
  // network blip, programmer error). We must respond non-2xx so Apple retries
  // delivery rather than silently dropping the event.
  let transientFailure = false;

  try {
    const data = payload.data as Record<string, unknown> | undefined;
    const txInfoSigned = typeof data?.signedTransactionInfo === "string" ? data.signedTransactionInfo : undefined;
    const renewalInfoSigned = typeof data?.signedRenewalInfo === "string" ? data.signedRenewalInfo : undefined;
    const txInfo = txInfoSigned ? await verifyAppleJWS(txInfoSigned) : null;
    // Some notification shapes (e.g., DID_CHANGE_RENEWAL_STATUS) carry only
    // signedRenewalInfo. Fall back to it for originalTransactionId when needed.
    const renewalInfo = renewalInfoSigned ? await verifyAppleJWS(renewalInfoSigned) : null;
    const originalTransactionId = (typeof txInfo?.originalTransactionId === "string" ? txInfo.originalTransactionId : undefined)
      ?? (typeof renewalInfo?.originalTransactionId === "string" ? renewalInfo.originalTransactionId : undefined);
    // Apple usually sends expiresDate as a number (ms epoch), but some
    // notification shapes / older clients send it as a numeric string.
    const expiresDateRaw = txInfo?.expiresDate;
    const expiresDate = typeof expiresDateRaw === "number"
      ? expiresDateRaw
      : (typeof expiresDateRaw === "string" && /^\d+$/.test(expiresDateRaw) ? Number(expiresDateRaw) : undefined);

    // Defense in depth: ensure the verified payload is actually for OUR app and
    // matches our configured environment (Production vs Sandbox).
    const expectedBundleId = process.env.APPLE_BUNDLE_ID;
    const txBundleId = typeof txInfo?.bundleId === "string" ? txInfo.bundleId : undefined;
    if (expectedBundleId && txBundleId && txBundleId !== expectedBundleId) {
      throw new Error(`bundleId mismatch: got ${txBundleId}, expected ${expectedBundleId}`);
    }
    const expectedEnv = getAppleEnvironment();
    const payloadEnv = typeof data?.environment === "string" ? data.environment : undefined;
    if (payloadEnv && payloadEnv !== expectedEnv) {
      throw new Error(`environment mismatch: got ${payloadEnv}, expected ${expectedEnv}`);
    }

    if (!originalTransactionId) {
      errorMessage = "No originalTransactionId in payload";
    } else {
      const [sub] = await db.select().from(userSubscriptions)
        .where(eq(userSubscriptions.appleOriginalTransactionId, originalTransactionId));
      if (!sub) {
        errorMessage = `No local subscription for originalTransactionId ${originalTransactionId}`;
      } else {
        userId = sub.userId;
        const kind = mapAppleNotification(notificationType, subtype);
        if (!kind) {
          errorMessage = `Unhandled notificationType: ${notificationType}`;
        } else {
          const r = await applyIapStateChange(sub, kind, expiresDate);
          appliedStatus = r.status;
          subscriptionRowId = r.subscriptionId;
        }
      }
    }
  } catch (e) {
    errorMessage = e instanceof Error ? e.message : "Unexpected error";
    transientFailure = true;
    console.error("Apple notification handler error:", e);
  }

  await db.update(iapWebhookEvents).set({
    userId,
    subscriptionId: subscriptionRowId,
    appliedStatus,
    errorMessage,
  }).where(eq(iapWebhookEvents.id, reservedId));

  if (transientFailure) {
    // 503 → Apple will retry delivery. Delete the reserved row so the retry
    // is NOT short-circuited by the unique-key conflict; otherwise idempotency
    // would silently swallow the redelivered event. (If the reserved-row
    // update above also failed, that's fine — the row simply doesn't exist.)
    try {
      await db.delete(iapWebhookEvents).where(eq(iapWebhookEvents.id, reservedId));
    } catch (delErr) {
      console.error("Failed to release reserved Apple webhook event row for retry:", delErr);
    }
    return res.status(503).json({ received: false, error: errorMessage });
  }
  res.json({ received: true });
});

// --- Google Play Real-Time Developer Notifications ---
// Google sends a Pub/Sub push: { message: { data: base64(JSON), messageId, ... } }.
// We verify a shared-secret token (configured in the Pub/Sub push subscription
// query string) and then fetch the latest subscription state from Google.
router.post("/billing/iap/google/notifications", async (req, res) => {
  // Two layers of webhook auth, both required when configured:
  //   1. Shared-secret query/header token (fail closed if env not set).
  //   2. Optional Google-signed OIDC bearer token (set GOOGLE_RTDN_OIDC_AUDIENCE
  //      in the Pub/Sub push subscription's audience claim to enforce).
  const expectedToken = process.env.GOOGLE_RTDN_VERIFICATION_TOKEN;
  if (!expectedToken) {
    console.error("Refusing Google IAP notification: GOOGLE_RTDN_VERIFICATION_TOKEN not set");
    return res.status(503).json({ error: "Webhook not configured" });
  }
  const providedToken = (req.query?.token as string | undefined) || (req.headers["x-goog-rtdn-token"] as string | undefined);
  if (providedToken !== expectedToken) {
    return res.status(401).json({ error: "Invalid verification token" });
  }
  const oidcAudience = process.env.GOOGLE_RTDN_OIDC_AUDIENCE;
  if (oidcAudience) {
    const ok = await verifyGoogleOidcToken(req.headers.authorization, oidcAudience);
    if (!ok) return res.status(401).json({ error: "Invalid Pub/Sub identity token" });
  }

  const message = req.body?.message;
  const messageId: string = message?.messageId || message?.message_id || `google_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const dataB64: string | undefined = message?.data;
  if (!dataB64) {
    await db.insert(iapWebhookEvents).values({
      platform: "google",
      eventId: messageId,
      errorMessage: "Missing message.data",
    }).onConflictDoNothing();
    return res.status(400).json({ error: "Missing message.data" });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(dataB64, "base64").toString("utf8")) as Record<string, unknown>;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.insert(iapWebhookEvents).values({
      platform: "google",
      eventId: messageId,
      errorMessage: `Invalid JSON: ${msg}`,
    }).onConflictDoNothing();
    return res.status(400).json({ error: "Invalid payload" });
  }

  // Atomic idempotency: reserve the row before processing. If a concurrent
  // delivery already inserted the same messageId, exit without side effects.
  const reserved = await db.insert(iapWebhookEvents).values({
    platform: "google",
    eventId: messageId,
    rawPayload: payload,
  }).onConflictDoNothing().returning({ id: iapWebhookEvents.id });
  if (reserved.length === 0) return res.json({ received: true, duplicate: true });
  const reservedId = reserved[0].id;

  let appliedStatus: string | null = null;
  let userId: number | null = null;
  let subscriptionRowId: number | null = null;
  let errorMessage: string | null = null;
  let notificationType: string | null = null;
  let transientFailure = false;

  try {
    const subNotif = payload.subscriptionNotification as Record<string, unknown> | undefined;
    if (!subNotif) {
      // Test publishes ({ testNotification: {...} }) and other notification kinds
      // (one-time products, voided purchases) are recorded but not acted on.
      errorMessage = "No subscriptionNotification in payload";
    } else {
      notificationType = String(subNotif.notificationType ?? "");
      const purchaseToken = typeof subNotif.purchaseToken === "string" ? subNotif.purchaseToken : undefined;
      const productId = typeof subNotif.subscriptionId === "string" ? subNotif.subscriptionId : undefined;

      if (!purchaseToken) {
        errorMessage = "Missing purchaseToken";
      } else {
        const [sub] = await db.select().from(userSubscriptions)
          .where(eq(userSubscriptions.googlePurchaseToken, purchaseToken));
        if (!sub) {
          errorMessage = `No local subscription for purchaseToken`;
        } else {
          userId = sub.userId;
          const kind = mapGoogleNotification(Number(notificationType));
          if (!kind) {
            errorMessage = `Unhandled notificationType: ${notificationType}`;
          } else {
            // Fetch latest expiry from Google so we can extend currentPeriodEnd.
            let expiryMs: number | null = null;
            const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME;
            if (packageName && productId) {
              try {
                const fetched = await verifyGooglePlayPurchase(packageName, productId, purchaseToken);
                if (fetched.valid && fetched.expiryTimeMillis) {
                  expiryMs = parseInt(fetched.expiryTimeMillis);
                }
              } catch (fetchErr) {
                console.error("Google Play subscription fetch failed:", fetchErr);
              }
            }
            const r = await applyIapStateChange(sub, kind, expiryMs);
            appliedStatus = r.status;
            subscriptionRowId = r.subscriptionId;
          }
        }
      }
    }
  } catch (e) {
    errorMessage = e instanceof Error ? e.message : "Unexpected error";
    transientFailure = true;
    console.error("Google notification handler error:", e);
  }

  await db.update(iapWebhookEvents).set({
    notificationType,
    userId,
    subscriptionId: subscriptionRowId,
    appliedStatus,
    errorMessage,
  }).where(eq(iapWebhookEvents.id, reservedId));

  if (transientFailure) {
    // 503 → Pub/Sub will retry delivery. Release the reserved row so the
    // redelivery isn't silently dropped by the ON CONFLICT idempotency check.
    try {
      await db.delete(iapWebhookEvents).where(eq(iapWebhookEvents.id, reservedId));
    } catch (delErr) {
      console.error("Failed to release reserved Google webhook event row for retry:", delErr);
    }
    return res.status(503).json({ received: false, error: errorMessage });
  }
  res.json({ received: true });
});

// --- Admin: IAP webhook health (last event, totals, recent failures) ---
router.get("/admin/iap/health", requireAuth, requireRole("admin"), async (_req, res) => {
  const [appleLast] = await db.select().from(iapWebhookEvents)
    .where(eq(iapWebhookEvents.platform, "apple"))
    .orderBy(desc(iapWebhookEvents.receivedAt))
    .limit(1);
  const [googleLast] = await db.select().from(iapWebhookEvents)
    .where(eq(iapWebhookEvents.platform, "google"))
    .orderBy(desc(iapWebhookEvents.receivedAt))
    .limit(1);

  const totals = await db.execute<{ platform: string; total: number; errors: number }>(sql`
    SELECT platform,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE error_message IS NOT NULL)::int AS errors
      FROM iap_webhook_events
     WHERE received_at > NOW() - INTERVAL '30 days'
     GROUP BY platform
  `);
  const totalRows = totals.rows;

  const recent = await db.select().from(iapWebhookEvents)
    .orderBy(desc(iapWebhookEvents.receivedAt))
    .limit(20);

  ok(res, {
    apple: {
      lastEventAt: appleLast?.receivedAt || null,
      lastNotificationType: appleLast?.notificationType || null,
      lastError: appleLast?.errorMessage || null,
      configured: isAppleIapConfigured(),
    },
    google: {
      lastEventAt: googleLast?.receivedAt || null,
      lastNotificationType: googleLast?.notificationType || null,
      lastError: googleLast?.errorMessage || null,
      configured: !!(process.env.GOOGLE_PLAY_PACKAGE_NAME && process.env.GOOGLE_SERVICE_ACCOUNT_KEY),
      verificationTokenSet: !!process.env.GOOGLE_RTDN_VERIFICATION_TOKEN,
    },
    totalsLast30Days: totalRows,
    recent: recent.map(r => ({
      id: r.id,
      platform: r.platform,
      eventId: r.eventId,
      notificationType: r.notificationType,
      notificationSubtype: r.notificationSubtype,
      userId: r.userId,
      subscriptionId: r.subscriptionId,
      appliedStatus: r.appliedStatus,
      errorMessage: r.errorMessage,
      receivedAt: r.receivedAt,
    })),
  });
});

// Legacy stub kept for backward compatibility — point any old configurations at
// the new platform-specific endpoints.
router.post("/billing/iap/webhook", async (_req, res) => {
  res.json({ received: true, deprecated: true, use: ["/billing/iap/apple/notifications", "/billing/iap/google/notifications"] });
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
