import { Router, type IRouter } from "express";
import { eq, desc, and, count, sql, isNull } from "drizzle-orm";
import { db } from "@workspace/db";
import { referralCodes, referralClicks, referralLedger, referralSettings, users } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { z } from "zod";
import crypto from "crypto";

const router: IRouter = Router();

// Generate an 8-char alphanumeric referral code
function generateReferralCode(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// Hash an IP address (SHA-256, truncated to 16 chars)
function hashIp(ip: string): string {
  return crypto.createHash("sha256").update(ip).digest("hex").substring(0, 16);
}

// Ensure referral settings row exists (single-row pattern)
async function ensureSettings() {
  const [existing] = await db.select().from(referralSettings);
  if (existing) return existing;
  const [created] = await db.insert(referralSettings).values({}).returning();
  return created;
}

// Ensure user has a referral code (auto-generated)
async function ensureReferralCode(userId: number) {
  const [existing] = await db.select().from(referralCodes).where(eq(referralCodes.userId, userId));
  if (existing) return existing;

  // Generate unique code with retry
  for (let i = 0; i < 5; i++) {
    const code = generateReferralCode();
    try {
      const [created] = await db.insert(referralCodes).values({ userId, code }).returning();
      return created;
    } catch {
      // Collision, retry
    }
  }
  throw new Error("Failed to generate unique referral code");
}

// --- Member Self-Service ---

router.get("/referral/me", requireAuth, async (req, res) => {
  const userId = req.user!.userId;

  const refCode = await ensureReferralCode(userId);
  const settings = await ensureSettings();

  // Count active referrals
  const [activeCount] = await db.select({ count: count() }).from(referralLedger)
    .where(and(eq(referralLedger.referrerId, userId), eq(referralLedger.status, "active")));

  // Calculate discount
  const activeReferrals = activeCount.count;
  const discountPercent = Math.min(
    activeReferrals * settings.discountPerReferral,
    settings.maxDiscountPercent
  );

  // Get referral list with referred user info
  const referrals = await db.select({
    id: referralLedger.id,
    status: referralLedger.status,
    discountPercent: referralLedger.discountPercent,
    createdAt: referralLedger.createdAt,
    deactivatedAt: referralLedger.deactivatedAt,
    referredUser: {
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
    },
  }).from(referralLedger)
    .innerJoin(users, eq(referralLedger.referredUserId, users.id))
    .where(eq(referralLedger.referrerId, userId))
    .orderBy(desc(referralLedger.createdAt));

  // Total click count
  const [clickCount] = await db.select({ count: count() }).from(referralClicks)
    .where(eq(referralClicks.referralCodeId, refCode.id));

  ok(res, {
    code: refCode.code,
    activeReferrals,
    totalClicks: clickCount.count,
    currentDiscountPercent: discountPercent,
    maxDiscountPercent: settings.maxDiscountPercent,
    referrals,
  });
});

// --- Invite Link Click Tracking ---

router.get("/referral/invite/:code", async (req, res) => {
  const { code } = req.params;

  const [refCode] = await db.select().from(referralCodes).where(eq(referralCodes.code, code.toUpperCase()));
  if (!refCode) return res.redirect("/auth");

  // Record the click
  const ip = req.headers["x-forwarded-for"]?.toString().split(",")[0] || req.ip || "unknown";
  await db.insert(referralClicks).values({
    referralCodeId: refCode.id,
    ipHash: hashIp(ip),
    userAgent: req.headers["user-agent"] || null,
    referrer: req.headers.referer || null,
    landingPage: req.originalUrl,
  });

  // Set referral cookie (HTTP-only, sameSite lax)
  const settings = await ensureSettings();
  res.cookie("ref", code.toUpperCase(), {
    httpOnly: true,
    sameSite: "lax",
    maxAge: settings.cookieDurationDays * 24 * 60 * 60 * 1000,
    path: "/",
  });

  // Redirect to signup
  res.redirect("/auth");
});

// --- Referral Leaderboard ---

router.get("/referral/leaderboard", requireAuth, async (_req, res) => {
  const leaders = await db.select({
    userId: referralLedger.referrerId,
    firstName: users.firstName,
    lastName: users.lastName,
    activeReferrals: count(),
  }).from(referralLedger)
    .innerJoin(users, eq(referralLedger.referrerId, users.id))
    .where(eq(referralLedger.status, "active"))
    .groupBy(referralLedger.referrerId, users.firstName, users.lastName)
    .orderBy(desc(count()))
    .limit(20);

  ok(res, leaders);
});

// --- Admin Referral Settings ---

router.get("/admin/referral/settings", requireAuth, requireRole("admin"), async (_req, res) => {
  const settings = await ensureSettings();
  ok(res, settings);
});

const updateSettingsSchema = z.object({
  discountPerReferral: z.number().min(0).max(1).optional(),
  maxDiscountPercent: z.number().min(0).max(1).optional(),
  referralWindowDays: z.number().int().min(1).optional(),
  cookieDurationDays: z.number().int().min(1).optional(),
  isActive: z.boolean().optional(),
});

router.patch("/admin/referral/settings", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid settings data");

  const settings = await ensureSettings();
  const [updated] = await db.update(referralSettings)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(referralSettings.id, settings.id))
    .returning();

  ok(res, updated);
});

// --- Admin Referral Stats ---

router.get("/admin/referral/stats", requireAuth, requireRole("admin"), async (_req, res) => {
  const [totalReferrals] = await db.select({ count: count() }).from(referralLedger);
  const [activeReferrals] = await db.select({ count: count() }).from(referralLedger)
    .where(eq(referralLedger.status, "active"));
  const [totalClicks] = await db.select({ count: count() }).from(referralClicks);
  const [conversions] = await db.select({ count: count() }).from(referralClicks)
    .where(sql`${referralClicks.convertedUserId} IS NOT NULL`);

  // Top referrers
  const topReferrers = await db.select({
    userId: referralLedger.referrerId,
    firstName: users.firstName,
    lastName: users.lastName,
    email: users.email,
    referralCount: count(),
  }).from(referralLedger)
    .innerJoin(users, eq(referralLedger.referrerId, users.id))
    .groupBy(referralLedger.referrerId, users.firstName, users.lastName, users.email)
    .orderBy(desc(count()))
    .limit(10);

  ok(res, {
    totalReferrals: totalReferrals.count,
    activeReferrals: activeReferrals.count,
    totalClicks: totalClicks.count,
    conversions: conversions.count,
    conversionRate: totalClicks.count > 0 ? (conversions.count / totalClicks.count * 100).toFixed(1) : "0",
    topReferrers,
  });
});

// --- Admin Referral Ledger ---

router.get("/admin/referral/ledger", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query);
  const statusFilter = req.query.status as string | undefined;

  const conditions: any[] = [];
  if (cursor) conditions.push(sql`${referralLedger.createdAt} < ${cursor}`);
  if (statusFilter) conditions.push(eq(referralLedger.status, statusFilter));

  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db.select({
    id: referralLedger.id,
    status: referralLedger.status,
    discountPercent: referralLedger.discountPercent,
    createdAt: referralLedger.createdAt,
    deactivatedAt: referralLedger.deactivatedAt,
    referrer: {
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
    },
  }).from(referralLedger)
    .innerJoin(users, eq(referralLedger.referrerId, users.id))
    .where(where)
    .orderBy(desc(referralLedger.createdAt))
    .limit(limit + 1);

  const result = buildPaginatedResponse(rows, limit, (r) => (r as any).createdAt?.toISOString());
  res.json(result);
});

export default router;
