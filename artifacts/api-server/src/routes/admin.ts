import { Router, type IRouter } from "express";
import { Readable } from "stream";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { eq, desc, lt, and, count, sql, gte, ilike, or, max, isNotNull, isNull } from "drizzle-orm";
import { db } from "@workspace/db";
import { users, userProfiles, cards, cardComments, cardInteractions, appSettings, memberRoles, userRoleAssignments, roleAuditLog, userSubscriptions, subscriptionPlans, userEntitlements, enrollments, topics, referralCodes, referralClicks, referralLedger, messages, contentHides } from "@workspace/db/schema";
import { requireAuth, requireRole, invalidateAccountStateCache } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { resolveMediaUrl, ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { needsAudioTranscode, transcodeAudioToM4a } from "../lib/audioTranscode";
import { triggerCommentCountReconcile } from "../jobs/comment-count-reconcile";
import { runPendingPaymentSweep, deletePendingMember, countPendingMembers } from "../jobs/pending-payment-sweep";
import { markUserSignupActive, invalidateSubscriptionGateCache } from "../shared/subscription-gate";
import { getStripeClient, getConnectedAccountId } from "./billing";
import { z } from "zod";

const objectStorageService = new ObjectStorageService();

const router: IRouter = Router();

const updateMemberSchema = z.object({
  isActive: z.boolean().optional(),
  role: z.enum(["admin", "member"]).optional(),
});

const updateSettingsSchema = z.object({
  appName: z.string().optional(),
  primaryColor: z.string().optional(),
  gradientStart: z.string().optional(),
  gradientEnd: z.string().optional(),
  logoUrl: z.string().optional(),
  fontFamily: z.string().optional(),
  enabledSections: z.object({
    feed: z.boolean().optional(),
    messaging: z.boolean().optional(),
    lms: z.boolean().optional(),
    streaming: z.boolean().optional(),
    referral: z.boolean().optional(),
    agents: z.boolean().optional(),
    openRegistration: z.boolean().optional(),
    memberPolls: z.boolean().optional(),
    defaultPostVisibility: z.enum(["public", "members", "paid", "private"]).optional(),
  }).passthrough().optional(),
  hmsAccessKey: z.string().optional(),
  hmsSecret: z.string().optional(),
  hmsRoomId: z.string().optional(),
  hmsTemplateId: z.string().optional(),
  hmsRoomCodeHost: z.string().optional(),
  hmsRoomCodeGuest: z.string().optional(),
  hmsBreakoutRoomCodes: z.array(z.string()).max(6).optional(),
});

router.get("/admin/dashboard", requireAuth, requireRole("admin"), async (_req, res) => {
  const [totalMembers] = await db.select({ count: count() }).from(users).where(eq(users.role, "member"));
  const [activeMembers] = await db.select({ count: count() }).from(users).where(and(eq(users.role, "member"), eq(users.isActive, true)));
  const [totalContent] = await db.select({ count: count() }).from(cards);
  const [publishedContent] = await db.select({ count: count() }).from(cards).where(eq(cards.status, "published"));
  const [totalComments] = await db.select({ count: count() }).from(cardComments);
  const totalLikesResult = await db.select({ total: sql<number>`COALESCE(SUM(${cards.likeCount}), 0)` }).from(cards);

  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

  const [recentSignups] = await db.select({ count: count() }).from(users).where(gte(users.createdAt, sevenDaysAgo));

  const [prevWeekMembers] = await db.select({ count: count() }).from(users)
    .where(and(eq(users.role, "member"), gte(users.createdAt, fourteenDaysAgo), lt(users.createdAt, sevenDaysAgo)));
  const [thisWeekMembers] = await db.select({ count: count() }).from(users)
    .where(and(eq(users.role, "member"), gte(users.createdAt, sevenDaysAgo)));

  const [prevWeekContent] = await db.select({ count: count() }).from(cards)
    .where(and(gte(cards.createdAt, fourteenDaysAgo), lt(cards.createdAt, sevenDaysAgo)));
  const [thisWeekContent] = await db.select({ count: count() }).from(cards)
    .where(gte(cards.createdAt, sevenDaysAgo));

  const [prevWeekComments] = await db.select({ count: count() }).from(cardComments)
    .where(and(gte(cardComments.createdAt, fourteenDaysAgo), lt(cardComments.createdAt, sevenDaysAgo)));
  const [thisWeekComments] = await db.select({ count: count() }).from(cardComments)
    .where(gte(cardComments.createdAt, sevenDaysAgo));

  const [prevWeekLikes] = await db.select({ count: count() }).from(cardInteractions)
    .where(and(eq(cardInteractions.type, "like"), gte(cardInteractions.createdAt, fourteenDaysAgo), lt(cardInteractions.createdAt, sevenDaysAgo)));
  const [thisWeekLikes] = await db.select({ count: count() }).from(cardInteractions)
    .where(and(eq(cardInteractions.type, "like"), gte(cardInteractions.createdAt, sevenDaysAgo)));

  function calcTrend(current: number, previous: number): number | null {
    if (previous === 0) return null;
    return Math.round(((current - previous) / previous) * 100);
  }

  const memberGrowthRaw = await db
    .select({
      date: sql<string>`TO_CHAR(${users.createdAt}, 'YYYY-MM-DD')`,
      count: count(),
    })
    .from(users)
    .where(gte(users.createdAt, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)))
    .groupBy(sql`TO_CHAR(${users.createdAt}, 'YYYY-MM-DD')`)
    .orderBy(sql`TO_CHAR(${users.createdAt}, 'YYYY-MM-DD')`);

  const contentByType = await db
    .select({ type: cards.type, count: count() })
    .from(cards)
    .where(eq(cards.status, "published"))
    .groupBy(cards.type);

  return ok(res, {
    totalMembers: totalMembers.count,
    activeMembers: activeMembers.count,
    totalContent: totalContent.count,
    publishedContent: publishedContent.count,
    totalComments: totalComments.count,
    totalLikes: Number(totalLikesResult[0]?.total || 0),
    recentSignups: recentSignups.count,
    trends: {
      members: calcTrend(thisWeekMembers.count, prevWeekMembers.count),
      content: calcTrend(thisWeekContent.count, prevWeekContent.count),
      comments: calcTrend(thisWeekComments.count, prevWeekComments.count),
      likes: calcTrend(thisWeekLikes.count, prevWeekLikes.count),
    },
    memberGrowth: memberGrowthRaw.map((r) => ({ date: r.date, count: r.count })),
    contentByType: contentByType.map((r) => ({ type: r.type, count: r.count })),
  });
});

router.get("/admin/members", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);
  const search = req.query.search ? String(req.query.search) : null;
  const status = req.query.status ? String(req.query.status) : null;

  const conditions: ReturnType<typeof eq>[] = [];
  if (cursor) conditions.push(lt(users.createdAt, new Date(cursor)));
  // Default behaviour (Task #259): when no `status` query param is provided
  // we return ONLY active members. Without this default, an admin client
  // that forgets to set the param would see every pending_payment row mixed
  // in with real members, defeating the lifecycle UX.
  if (!status || status === "active") {
    conditions.push(eq(users.isActive, true));
    conditions.push(eq(users.signupStatus, "active"));
  } else if (status === "inactive") {
    conditions.push(eq(users.isActive, false));
  } else if (status === "pending") {
    conditions.push(eq(users.signupStatus, "pending_payment"));
  } else if (status === "all") {
    // explicit escape hatch: no lifecycle/active filter
  }
  if (search) {
    conditions.push(
      or(
        ilike(users.username, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(users.firstName, `%${search}%`),
        ilike(users.lastName, `%${search}%`)
      ) as ReturnType<typeof eq>
    );
  }

  const rows = await db
    .select({ user: users, profile: userProfiles })
    .from(users)
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(users.createdAt))
    .limit(limit + 1);

  const enriched = await Promise.all(rows.map(async (r) => {
    const [postCount] = await db.select({ count: count() }).from(cards).where(eq(cards.authorId, r.user.id));
    const [commentCount] = await db.select({ count: count() }).from(cardComments).where(eq(cardComments.authorId, r.user.id));

    const assignments = await db.select({ role: memberRoles })
      .from(userRoleAssignments)
      .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
      .where(and(eq(userRoleAssignments.userId, r.user.id), eq(userRoleAssignments.isActive, true)));

    return {
      id: r.user.id,
      email: r.user.email,
      username: r.user.username,
      role: r.user.role,
      firstName: r.user.firstName,
      lastName: r.user.lastName,
      isActive: r.user.isActive,
      complimentaryAccess: r.user.complimentaryAccess,
      twoFactorEnabled: r.user.twoFactorEnabled,
      signupStatus: r.user.signupStatus,
      createdAt: r.user.createdAt.toISOString(),
      profile: r.profile ? {
        bio: r.profile.bio,
        avatarUrl: await resolveMediaUrl(r.profile.avatarUrl),
        location: r.profile.location,
        website: r.profile.website,
      } : null,
      roles: assignments.map((a) => a.role).filter(Boolean).map((role) => ({
        ...role,
        createdAt: role!.createdAt.toISOString(),
      })),
      postCount: postCount.count,
      commentCount: commentCount.count,
    };
  }));

  const result = buildPaginatedResponse(enriched, limit, (item) => item.createdAt);
  return res.json(result);
});

// --- Pending-payment lifecycle (Task #259) ---
// IMPORTANT: these MUST be declared BEFORE GET /admin/members/:id, otherwise
// the parametric route would catch /admin/members/pending-count and
// /admin/members/pending/sweep with parseInt(":id") returning NaN → 400.

router.get("/admin/members/pending-count", requireAuth, requireRole("admin"), async (_req, res) => {
  const { total, sweepEligible } = await countPendingMembers();
  return ok(res, { count: total, sweepEligibleCount: sweepEligible });
});

router.post("/admin/members/pending/sweep", requireAuth, requireRole("admin"), async (req, res) => {
  const result = await runPendingPaymentSweep(req.log);
  return ok(res, { processed: result.processed });
});

router.delete("/admin/members/:id/pending", requireAuth, requireRole("admin"), async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);
  const deleted = await deletePendingMember(userId, req.log);
  if (!deleted) return error(res, "User is not eligible for pending-payment deletion (already paid, comped, or absent)", 409);
  return ok(res, { id: userId, deleted: true });
});

router.get("/admin/members/:id", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (isNaN(userId)) return error(res, "Invalid ID", 400);

    const [row] = await db
      .select({ user: users, profile: userProfiles })
      .from(users)
      .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) return error(res, "User not found", 404);

    const [postCount] = await db.select({ count: count() }).from(cards).where(eq(cards.authorId, userId));
    const [commentCount] = await db.select({ count: count() }).from(cardComments).where(eq(cardComments.authorId, userId));

    const [lastPost] = await db.select({ latest: max(cards.createdAt) }).from(cards).where(eq(cards.authorId, userId));
    const [lastComment] = await db.select({ latest: max(cardComments.createdAt) }).from(cardComments).where(eq(cardComments.authorId, userId));
    const lastPostDate = lastPost?.latest;
    const lastCommentDate = lastComment?.latest;
    let lastActiveAt: string | null = null;
    if (lastPostDate && lastCommentDate) {
      lastActiveAt = (lastPostDate > lastCommentDate ? lastPostDate : lastCommentDate).toISOString();
    } else if (lastPostDate) {
      lastActiveAt = lastPostDate.toISOString();
    } else if (lastCommentDate) {
      lastActiveAt = lastCommentDate.toISOString();
    }

    const assignments = await db.select({
      role: memberRoles,
      assignedBy: userRoleAssignments.assignedBy,
      assignedAt: userRoleAssignments.createdAt,
    })
      .from(userRoleAssignments)
      .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
      .where(and(eq(userRoleAssignments.userId, userId), eq(userRoleAssignments.isActive, true)));

    const [sub] = await db.select({
      subscription: userSubscriptions,
      plan: subscriptionPlans,
    }).from(userSubscriptions)
      .leftJoin(subscriptionPlans, eq(userSubscriptions.planId, subscriptionPlans.id))
      .where(eq(userSubscriptions.userId, userId));

    const [entitlement] = await db.select().from(userEntitlements).where(eq(userEntitlements.userId, userId));

    const courseEnrollments = await db.select({
      enrollment: enrollments,
      courseName: topics.name,
    }).from(enrollments)
      .leftJoin(topics, eq(enrollments.courseId, topics.id))
      .where(eq(enrollments.userId, userId));

    const [refCode] = await db.select().from(referralCodes).where(eq(referralCodes.userId, userId));
    let referral: {
      code: string;
      clicks: number;
      conversions: number;
      totalDiscount: number;
    } | null = null;
    if (refCode) {
      const [clickCount] = await db.select({ count: count() }).from(referralClicks).where(eq(referralClicks.referralCodeId, refCode.id));
      const [conversionCount] = await db.select({ count: count() }).from(referralClicks).where(and(eq(referralClicks.referralCodeId, refCode.id), sql`${referralClicks.convertedUserId} IS NOT NULL`));
      const ledgerEntries = await db.select({ discountPercent: referralLedger.discountPercent }).from(referralLedger).where(eq(referralLedger.referrerId, userId));
      const totalDiscount = ledgerEntries.reduce((sum, e) => sum + (e.discountPercent || 0), 0);
      referral = {
        code: refCode.code,
        clicks: clickCount.count,
        conversions: conversionCount.count,
        totalDiscount,
      };
    }

    return ok(res, {
      id: row.user.id,
      email: row.user.email,
      username: row.user.username,
      role: row.user.role,
      firstName: row.user.firstName,
      lastName: row.user.lastName,
      isActive: row.user.isActive,
      complimentaryAccess: row.user.complimentaryAccess,
      twoFactorEnabled: row.user.twoFactorEnabled,
      emailVerified: row.user.emailVerified,
      signupStatus: row.user.signupStatus,
      createdAt: row.user.createdAt.toISOString(),
      profile: row.profile ? {
        bio: row.profile.bio,
        avatarUrl: await resolveMediaUrl(row.profile.avatarUrl),
        location: row.profile.location,
        website: row.profile.website,
      } : null,
      roles: assignments.map((a) => a.role).filter(Boolean).map((role) => ({
        ...role,
        createdAt: role!.createdAt.toISOString(),
        assignedBy: assignments.find((x) => x.role?.id === role!.id)?.assignedBy || "manual",
        assignedAt: assignments.find((x) => x.role?.id === role!.id)?.assignedAt?.toISOString() || null,
      })),
      postCount: postCount.count,
      commentCount: commentCount.count,
      lastActiveAt,
      subscription: sub ? {
        id: sub.subscription.id,
        status: sub.subscription.status,
        source: sub.subscription.source,
        billingInterval: sub.subscription.billingInterval,
        stripeSubscriptionId: sub.subscription.stripeSubscriptionId,
        stripeCustomerId: sub.subscription.stripeCustomerId,
        currentPeriodEnd: sub.subscription.currentPeriodEnd?.toISOString() || null,
        cancelledAt: sub.subscription.cancelledAt?.toISOString() || null,
        createdAt: sub.subscription.createdAt.toISOString(),
        plan: sub.plan ? {
          id: sub.plan.id,
          name: sub.plan.name,
          priceMonthly: sub.plan.priceMonthly,
          priceAnnual: sub.plan.priceAnnual,
        } : null,
      } : null,
      entitlements: entitlement ? {
        planLevel: entitlement.planLevel,
        features: entitlement.features,
        limits: entitlement.limits,
        source: entitlement.source,
        expiresAt: entitlement.expiresAt?.toISOString() || null,
      } : null,
      courseEnrollments: courseEnrollments.map((e) => ({
        id: e.enrollment.id,
        courseId: e.enrollment.courseId,
        courseName: e.courseName || "Unknown Course",
        status: e.enrollment.status,
        progress: e.enrollment.progress,
        completedAt: e.enrollment.completedAt?.toISOString() || null,
        enrolledAt: e.enrollment.createdAt.toISOString(),
      })),
      referral,
    });
  } catch (err: unknown) {
    return error(res, "Failed to fetch member detail", 500);
  }
});

router.patch("/admin/members/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateMemberSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);

  const [user] = await db.update(users)
    .set(parsed.data)
    .where(eq(users.id, userId))
    .returning();

  if (!user) return error(res, "User not found", 404);

  // If the role changed, evict the account-state cache entry immediately so
  // the user's very next API request picks up the new role (rather than waiting
  // for the 30-second TTL to expire).
  if (parsed.data.role !== undefined) {
    invalidateAccountStateCache(userId);
  }

  return ok(res, {
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    firstName: user.firstName,
    lastName: user.lastName,
    isActive: user.isActive,
    twoFactorEnabled: user.twoFactorEnabled,
    createdAt: user.createdAt.toISOString(),
  });
});

router.post("/admin/members/:id/verify-email", requireAuth, requireRole("admin"), async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);

  const [user] = await db.update(users)
    .set({
      emailVerified: true,
      emailVerificationToken: null,
      emailVerificationTokenExpiresAt: null,
    })
    .where(eq(users.id, userId))
    .returning();

  if (!user) return error(res, "User not found", 404);

  return ok(res, {
    id: user.id,
    emailVerified: user.emailVerified,
  });
});

router.patch("/admin/members/:id/email", requireAuth, requireRole("admin"), async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);

  const parsed = z.object({ email: z.string().email() }).safeParse(req.body);
  if (!parsed.success) return error(res, "Valid email address required", 400);

  const newEmail = parsed.data.email.toLowerCase();

  const [conflict] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, newEmail))
    .limit(1);
  if (conflict && conflict.id !== userId) {
    return error(res, "That email address is already in use by another account", 409);
  }

  const [user] = await db
    .update(users)
    .set({ email: newEmail, emailVerified: false, emailVerificationToken: null, emailVerificationTokenExpiresAt: null })
    .where(eq(users.id, userId))
    .returning();

  if (!user) return error(res, "User not found", 404);

  return ok(res, { id: user.id, email: user.email, emailVerified: user.emailVerified });
});

router.get("/app/settings", async (_req, res) => {
  let [settings] = await db.select().from(appSettings).limit(1);
  if (!settings) {
    [settings] = await db.insert(appSettings).values({}).returning();
  }
  return ok(res, {
    appName: settings.appName || "Lions Not Sheep",
    primaryColor: settings.primaryColor || "",
    gradientStart: settings.gradientStart || "",
    gradientEnd: settings.gradientEnd || "",
    logoUrl: settings.logoUrl || "",
    fontFamily: settings.fontFamily || "",
    enabledSections: settings.enabledSections ?? {
      feed: true,
      messaging: true,
      lms: true,
      streaming: true,
      referral: true,
      agents: true,
    },
  });
});

router.get("/app/brand-logo", async (req, res) => {
  try {
    const [settings] = await db.select().from(appSettings).limit(1);
    const logoUrl = settings?.logoUrl || "";

    if (!logoUrl || logoUrl.startsWith("http://") || logoUrl.startsWith("https://")) {
      error(res, "No stored logo", 404);
      return;
    }

    const objectFile = await objectStorageService.getObjectEntityFile(logoUrl);
    const response = await objectStorageService.downloadObject(objectFile, 86400);

    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.setHeader("Cache-Control", "public, max-age=86400");

    if (response.body) {
      const nodeStream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>);
      nodeStream.pipe(res);
    } else {
      res.end();
    }
  } catch (err: unknown) {
    if (err instanceof ObjectNotFoundError) {
      error(res, "Logo not found", 404);
      return;
    }
    req.log.error({ err }, "Error serving brand logo");
    error(res, "Failed to serve brand logo", 500);
  }
});

router.get("/admin/settings", requireAuth, requireRole("admin"), async (_req, res) => {
  let [settings] = await db.select().from(appSettings).limit(1);

  if (!settings) {
    [settings] = await db.insert(appSettings).values({}).returning();
  }

  return ok(res, {
    ...settings,
    updatedAt: settings.updatedAt?.toISOString() || null,
  });
});

router.patch("/admin/settings", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  let [settings] = await db.select().from(appSettings).limit(1);

  if (!settings) {
    [settings] = await db.insert(appSettings).values({
      ...parsed.data,
      updatedAt: new Date(),
    }).returning();
  } else {
    [settings] = await db.update(appSettings)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(appSettings.id, settings.id))
      .returning();
  }

  return ok(res, {
    ...settings,
    updatedAt: settings.updatedAt?.toISOString() || null,
  });
});

router.get("/admin/activity", requireAuth, requireRole("admin"), async (req, res) => {
  const limitParam = req.query.limit ? parseInt(String(req.query.limit), 10) : 20;
  const limitVal = Math.min(Math.max(limitParam, 1), 50);

  const recentCards = await db
    .select({
      id: cards.id,
      type: sql<string>`'card_' || ${cards.status}`,
      authorId: cards.authorId,
      authorUsername: users.username,
      title: cards.title,
      createdAt: cards.createdAt,
    })
    .from(cards)
    .leftJoin(users, eq(cards.authorId, users.id))
    .orderBy(desc(cards.createdAt))
    .limit(limitVal);

  const recentAudit = await db
    .select({
      id: roleAuditLog.id,
      type: sql<string>`'role_' || ${roleAuditLog.action}`,
      userId: roleAuditLog.userId,
      performedBy: roleAuditLog.performedBy,
      createdAt: roleAuditLog.createdAt,
    })
    .from(roleAuditLog)
    .orderBy(desc(roleAuditLog.createdAt))
    .limit(limitVal);

  const activities = [
    ...recentCards.map((c) => ({
      id: typeof c.id === "string" ? parseInt(c.id, 10) || 0 : c.id,
      type: c.type,
      description: `${c.authorUsername || "Unknown"} created "${c.title || "Untitled"}"`,
      userId: c.authorId,
      userName: c.authorUsername || "Unknown",
      createdAt: c.createdAt.toISOString(),
    })),
    ...recentAudit.map((a) => ({
      id: a.id,
      type: a.type,
      description: `Role action: ${a.type}`,
      userId: a.userId,
      userName: "",
      createdAt: a.createdAt.toISOString(),
    })),
  ]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limitVal);

  return ok(res, activities);
});

function generateTemporaryPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(14);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

const createMemberSchema = z.object({
  email: z.string().email(),
  firstName: z.string().trim().min(1).optional(),
  lastName: z.string().trim().min(1).optional(),
  role: z.enum(["admin", "member"]).default("member"),
  complimentaryAccess: z.boolean().default(true),
});

router.post("/admin/members", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createMemberSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const email = parsed.data.email.toLowerCase().trim();
  const { firstName, lastName, role, complimentaryAccess } = parsed.data;

  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing) return error(res, "A user with this email already exists", 409);

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await bcrypt.hash(temporaryPassword, 10);

  const [created] = await db.insert(users).values({
    email,
    passwordHash,
    role,
    firstName: firstName || null,
    lastName: lastName || null,
    isActive: true,
    emailVerified: true,
    complimentaryAccess,
    mustChangePassword: true,
    // Admin-created members bypass the public signup gate entirely
    // (Task #259) — they're provisioned with comp by default and should
    // never land in the pending_payment sweep. Set explicitly so this
    // does not silently regress if the column default ever changes.
    signupStatus: "active",
  }).returning();

  console.log(`[admin] Member created directly: id=${created.id} email=${created.email} role=${created.role} comp=${created.complimentaryAccess} by admin=${req.user!.userId}`);

  return ok(res, {
    id: created.id,
    email: created.email,
    firstName: created.firstName,
    lastName: created.lastName,
    role: created.role,
    complimentaryAccess: created.complimentaryAccess,
    temporaryPassword,
  });
});

router.patch("/admin/members/:id/complimentary-access", requireAuth, requireRole("admin"), async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);

  const schema = z.object({ complimentaryAccess: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [user] = await db.update(users)
    .set({ complimentaryAccess: parsed.data.complimentaryAccess })
    .where(eq(users.id, userId))
    .returning();

  if (!user) return error(res, "User not found", 404);

  // Granting comp is a way to provision an account without payment
  // (Task #259), so it must also flip a pending_payment row to active
  // and unblock the user from the subscription gate immediately.
  // Revoking comp leaves signup_status alone — if they're paid, they
  // stay active; if they were never paid, they're still 'active' from
  // the original comp grant and the gate's subscription check decides.
  if (parsed.data.complimentaryAccess) {
    await markUserSignupActive(user.id);
  }

  return ok(res, {
    id: user.id,
    complimentaryAccess: user.complimentaryAccess,
  });
});

// Admin self-serve cancel/resume of a member's Stripe subscription. Mirrors
// the member-facing /billing/cancel and /billing/resume endpoints (Task #266)
// but acts on any user the admin selects. IAP subscriptions remain
// store-managed and are rejected here.

router.post("/admin/members/:id/cancel-subscription", requireAuth, requireRole("admin"), async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return error(res, "Invalid ID", 400);

  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, targetId));
  if (!existingSub) return error(res, "No subscription found for this member", 404);
  if (existingSub.source !== "stripe") {
    return error(res, "This member's subscription is managed by their App Store or Play Store account and cannot be cancelled here", 400);
  }
  if (!existingSub.stripeSubscriptionId) {
    return error(res, "No Stripe subscription found for this member", 404);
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
    await db.update(userSubscriptions).set({
      cancelledAt: new Date(),
      currentPeriodEnd: updated.current_period_end
        ? new Date(updated.current_period_end * 1000)
        : existingSub.currentPeriodEnd,
    }).where(eq(userSubscriptions.id, existingSub.id));
    invalidateSubscriptionGateCache(targetId);
    req.log.info({ adminId: req.user!.userId, targetUserId: targetId, subscriptionId: existingSub.stripeSubscriptionId }, "admin cancelled member subscription");
    return ok(res, {
      cancelAtPeriodEnd: true,
      currentPeriodEnd: updated.current_period_end
        ? new Date(updated.current_period_end * 1000).toISOString()
        : existingSub.currentPeriodEnd?.toISOString() ?? null,
    });
  } catch (e: any) {
    req.log.error({ err: e, adminId: req.user!.userId, targetUserId: targetId }, "admin stripe cancel failed");
    return error(res, `Could not cancel subscription: ${e.message}`, 500);
  }
});

router.post("/admin/members/:id/resume-subscription", requireAuth, requireRole("admin"), async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return error(res, "Invalid ID", 400);

  const stripeClient = await getStripeClient();
  if (!stripeClient) return error(res, "Stripe is not configured", 503);
  const connectedAccount = getConnectedAccountId();

  const [existingSub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.userId, targetId));
  if (!existingSub) return error(res, "No subscription found for this member", 404);
  if (existingSub.source !== "stripe") {
    return error(res, "This member's subscription is managed by their App Store or Play Store account", 400);
  }
  if (!existingSub.stripeSubscriptionId) {
    return error(res, "No Stripe subscription found for this member", 404);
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
    invalidateSubscriptionGateCache(targetId);
    req.log.info({ adminId: req.user!.userId, targetUserId: targetId, subscriptionId: existingSub.stripeSubscriptionId }, "admin resumed member subscription");
    return ok(res, { cancelAtPeriodEnd: false, status: newStatus });
  } catch (e: any) {
    req.log.error({ err: e, adminId: req.user!.userId, targetUserId: targetId }, "admin stripe resume failed");
    return error(res, `Could not resume subscription: ${e.message}`, 500);
  }
});

/**
 * One-shot backfill that re-encodes existing voice-note attachments to
 * iOS-compatible AAC/m4a. Task #182 added on-upload transcoding for new
 * voice notes, but messages recorded before that fix are still stored
 * in WebM/Opus (or another codec AVPlayer cannot decode) and would
 * remain silent on iPhone.
 *
 * For each voice message we:
 *   - look up the underlying object in storage
 *   - read its content-type metadata
 *   - if it needs transcoding, download the bytes, run them through the
 *     same ffmpeg pipeline as the upload path, and overwrite the object
 *     (same path) with the new bytes + content-type
 *   - already-compatible files (m4a, mp3, wav, mp4, aac…) are skipped
 *
 * Per-message failures (corrupt source, missing object, ffmpeg error)
 * are recorded and the loop keeps going, so one bad row does not stop
 * the rest of the migration. Pass `?dryRun=1` to scan without writing.
 *
 * The same object path keeps serving the now-playable bytes, so message
 * rows do not need to be touched — the content-type is stored on the
 * object metadata, which is what the GET endpoints serve back to the
 * client.
 */
const backfillQuerySchema = z.object({
  dryRun: z.union([z.literal("1"), z.literal("true"), z.literal("0"), z.literal("false")]).optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
});

router.post(
  "/admin/maintenance/voice-notes-backfill",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const parsedQuery = backfillQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return error(res, "Invalid query parameters", 400);
    }
    const dryRun = parsedQuery.data.dryRun === "1" || parsedQuery.data.dryRun === "true";
    const limit = parsedQuery.data.limit;

    const baseQuery = db
      .select({
        id: messages.id,
        mediaUrl: messages.mediaUrl,
      })
      .from(messages)
      .where(
        and(
          eq(messages.type, "voice"),
          isNotNull(messages.mediaUrl),
          isNull(messages.deletedAt),
        ),
      )
      .orderBy(messages.createdAt);

    const rows = limit ? await baseQuery.limit(limit) : await baseQuery;

    req.log.info(
      { admin: req.user!.userId, dryRun, total: rows.length },
      "Voice-note backfill: starting scan",
    );

    type FailureEntry = {
      messageId: string;
      mediaUrl: string | null;
      contentType: string | null;
      reason: string;
    };

    let scanned = 0;
    let converted = 0;
    let skipped = 0;
    let failed = 0;
    let missing = 0;
    const failures: FailureEntry[] = [];

    for (const row of rows) {
      scanned += 1;
      const mediaUrl = row.mediaUrl;
      if (!mediaUrl) {
        skipped += 1;
        continue;
      }

      // Normalize the various URL forms voice notes might have been
      // stored as back to the canonical `/objects/<id>` path that
      // getObjectEntityFile expects:
      //   - relative `/objects/<id>` (current upload pipeline)
      //   - relative `/api/storage/objects/<id>` (legacy API path)
      //   - relative `/api/storage/public-objects/<id>` (legacy public)
      //   - absolute `https://<host>/api/storage/objects/<id>` (seed
      //     data and old clients that stored fully-qualified URLs)
      let pathPart = mediaUrl;
      if (/^https?:\/\//i.test(pathPart)) {
        try {
          pathPart = new URL(pathPart).pathname;
        } catch {
          skipped += 1;
          continue;
        }
      }

      let objectPath = pathPart;
      if (objectPath.startsWith("/api/storage/objects/")) {
        objectPath = objectPath.replace("/api/storage/objects/", "/objects/");
      } else if (objectPath.startsWith("/api/storage/public-objects/")) {
        objectPath = objectPath.replace("/api/storage/public-objects/", "/objects/");
      }

      if (!objectPath.startsWith("/objects/")) {
        // Not stored in our object storage (e.g. external URL we don't
        // recognise) — nothing to do.
        skipped += 1;
        continue;
      }

      try {
        let objectFile;
        try {
          objectFile = await objectStorageService.getObjectEntityFile(objectPath);
        } catch (err) {
          if (err instanceof ObjectNotFoundError) {
            missing += 1;
            failures.push({
              messageId: row.id,
              mediaUrl,
              contentType: null,
              reason: "object missing in storage",
            });
            req.log.warn(
              { messageId: row.id, mediaUrl },
              "Voice-note backfill: object missing in storage",
            );
            continue;
          }
          throw err;
        }

        const [metadata] = await objectFile.getMetadata();
        const contentType = String(metadata.contentType ?? "");

        if (!needsAudioTranscode(contentType)) {
          skipped += 1;
          continue;
        }

        if (dryRun) {
          converted += 1;
          req.log.info(
            { messageId: row.id, mediaUrl, contentType },
            "Voice-note backfill: would transcode (dry run)",
          );
          continue;
        }

        const sourceChunks: Buffer[] = [];
        await new Promise<void>((resolve, reject) => {
          objectFile
            .createReadStream()
            .on("data", (c: Buffer) => sourceChunks.push(c))
            .on("end", () => resolve())
            .on("error", reject);
        });
        const sourceBuf = Buffer.concat(sourceChunks);

        const { data: transcoded, contentType: newType } =
          await transcodeAudioToM4a(sourceBuf);

        await objectFile.save(transcoded, {
          contentType: newType,
          resumable: false,
          metadata: { contentType: newType },
        });

        converted += 1;
        req.log.info(
          {
            messageId: row.id,
            mediaUrl,
            from: contentType,
            to: newType,
            inputBytes: sourceBuf.length,
            outputBytes: transcoded.length,
          },
          "Voice-note backfill: transcoded to iOS-compatible AAC/m4a",
        );
      } catch (err: unknown) {
        failed += 1;
        const reason = err instanceof Error ? err.message : String(err);
        failures.push({ messageId: row.id, mediaUrl, contentType: null, reason });
        req.log.error(
          { messageId: row.id, mediaUrl, err: reason },
          "Voice-note backfill: failed to convert message",
        );
      }
    }

    req.log.info(
      { admin: req.user!.userId, dryRun, scanned, converted, skipped, failed, missing },
      "Voice-note backfill: finished",
    );

    return ok(res, {
      dryRun,
      scanned,
      converted,
      skipped,
      failed,
      missing,
      failures,
    });
  },
);

// POST /admin/maintenance/reconcile-comment-counts —
// Recompute `cards.comment_count` from the live `card_comments` table.
// Useful after any incident where the cached counter may have drifted
// (mid-transaction crashes, manual data fixes, bulk operations). The
// scheduled job runs daily; this endpoint lets an admin trigger it
// on demand.
router.post(
  "/admin/maintenance/reconcile-comment-counts",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    try {
      const result = await triggerCommentCountReconcile(req.log, "admin");
      if (!result) {
        // Another reconcile (scheduled or admin-triggered) is already
        // running. Tell the caller so they can retry instead of silently
        // returning stale-looking zeros.
        return error(
          res,
          "A reconcile is already in progress. Try again shortly.",
          409,
        );
      }
      req.log.info(
        { admin: req.user!.userId, scanned: result.scanned, updated: result.updated },
        "Comment-count reconcile: triggered by admin",
      );
      // Cap the response payload so a large reconcile event doesn't ship
      // a multi-MB JSON body to the admin browser. The full per-card
      // drift detail is still in the server logs for audit.
      const MAX_DRIFTS_RETURNED = 100;
      const truncated = result.drifts.length > MAX_DRIFTS_RETURNED;
      return ok(res, {
        scanned: result.scanned,
        updated: result.updated,
        drifts: truncated ? result.drifts.slice(0, MAX_DRIFTS_RETURNED) : result.drifts,
        truncated,
      });
    } catch (err) {
      req.log.error({ err }, "Comment-count reconcile: admin trigger failed");
      return error(res, "Reconcile failed", 500);
    }
  },
);

// DELETE /admin/members/:id/hides — Admin clears a specific content hide for a user.
// Useful when a member accidentally hides a card and cannot see it in their feed.
router.delete(
  "/admin/members/:id/hides",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const targetUserId = Number(req.params.id);
    if (!Number.isFinite(targetUserId)) return error(res, "Invalid user id", 400);
    const parsed = z.object({
      targetType: z.enum(["card", "comment", "user", "message"]),
      targetId: z.string().min(1),
    }).safeParse(req.body);
    if (!parsed.success) return error(res, "Validation failed", 400);
    await db
      .delete(contentHides)
      .where(
        and(
          eq(contentHides.userId, targetUserId),
          eq(contentHides.targetType, parsed.data.targetType),
          eq(contentHides.targetId, parsed.data.targetId),
        ),
      );
    req.log.info(
      { admin: req.user!.userId, targetUserId, ...parsed.data },
      "Admin cleared content hide for user",
    );
    return ok(res, { hidden: false });
  },
);

export default router;

