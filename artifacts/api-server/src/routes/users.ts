import { Router, type IRouter } from "express";
import { eq, ilike, or, desc, lt, and, count, isNotNull, inArray } from "drizzle-orm";
import crypto from "crypto";
import { db } from "@workspace/db";
import { users, userProfiles, memberRoles, userRoleAssignments, invites } from "@workspace/db/schema";
import { enrollments, topics } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { requireActiveSubscription, filterEntitledUserIds } from "../shared/subscription-gate";
import { ok, error, generateId, getAppUrl } from "../shared/utils";
import { parsePaginationParams, encodeCursor } from "../shared/pagination";
import { geocodeLocation } from "../services/geocoding";
import { resolveMediaUrl, ObjectStorageService } from "../lib/objectStorage";
import { rejectUnownedPrivateMediaUrls } from "../shared/objectOwnership";
import { z } from "zod";
import { CompleteOnboardingResponse } from "@workspace/api-zod";
import { sql } from "drizzle-orm";
import { getBlockedUserIdsBi } from "../shared/safety";
import { findBlockedTerm, respondContentBlocked } from "../lib/content-filter";
import { optionalAuth } from "../shared/auth";

const objectStorageService = new ObjectStorageService();

function normalizeMediaPath(path: string): string {
  if (path.startsWith("/api/storage/objects/")) {
    return path.replace("/api/storage/objects/", "/objects/");
  }
  if (path.startsWith("/api/storage/public-objects/")) {
    return path.replace("/api/storage/public-objects/", "/objects/");
  }
  return path;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

const router: IRouter = Router();

const updateProfileSchema = z.object({
  bio: z.string().optional(),
  avatarUrl: z.string().optional(),
  location: z.string().optional(),
  website: z.string().url().optional().or(z.literal("")),
  showOnMap: z.boolean().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  introVideoUrl: z.string().refine((v) => v === "" || v.startsWith("/api/storage/") || v.startsWith("/objects/") || /^https?:\/\//.test(v), { message: "Must be a valid URL or storage path" }).optional(),
  interests: z.array(z.string()).optional(),
  lookingFor: z.string().max(500).optional(),
  haveToOffer: z.string().max(500).optional(),
  instagramUrl: z.string().refine((v) => v === "" || /^https?:\/\//.test(v), { message: "Must be a valid HTTP(S) URL" }).optional(),
  twitterUrl: z.string().refine((v) => v === "" || /^https?:\/\//.test(v), { message: "Must be a valid HTTP(S) URL" }).optional(),
  linkedinUrl: z.string().refine((v) => v === "" || /^https?:\/\//.test(v), { message: "Must be a valid HTTP(S) URL" }).optional(),
});

async function buildProfileResponse(profile: typeof userProfiles.$inferSelect | null) {
  if (!profile) return null;
  let parsedInterests: string[] = [];
  if (profile.interests) {
    try { parsedInterests = JSON.parse(profile.interests); } catch { parsedInterests = []; }
  }
  const [signedAvatarUrl, signedIntroVideoUrl] = await Promise.all([
    resolveMediaUrl(profile.avatarUrl),
    resolveMediaUrl(profile.introVideoUrl),
  ]);
  return {
    bio: profile.bio,
    avatarUrl: signedAvatarUrl,
    location: profile.location,
    website: profile.website,
    latitude: profile.latitude,
    longitude: profile.longitude,
    showOnMap: profile.showOnMap,
    introVideoUrl: signedIntroVideoUrl,
    interests: parsedInterests,
    lookingFor: profile.lookingFor,
    haveToOffer: profile.haveToOffer,
    instagramUrl: profile.instagramUrl,
    twitterUrl: profile.twitterUrl,
    linkedinUrl: profile.linkedinUrl,
    onboardingCompletedAt: profile.onboardingCompletedAt ? profile.onboardingCompletedAt.toISOString() : null,
  };
}

router.get("/users", requireAuth, requireActiveSubscription, async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);
  const search = req.query.search ? String(req.query.search) : null;

  const baseConditions: ReturnType<typeof eq>[] = [eq(users.isActive, true)];
  baseConditions.push(sql`${users.deletedAt} IS NULL`);
  baseConditions.push(sql`${users.bannedAt} IS NULL`);
  const blockedIdsList = await getBlockedUserIdsBi(req.user?.userId);
  if (blockedIdsList.size > 0) {
    baseConditions.push(sql`${users.id} NOT IN (${sql.join([...blockedIdsList].map((i) => sql`${i}`), sql`, `)})`);
  }
  if (search) {
    const searchConditions = [
      ilike(users.username, `%${search}%`),
      ilike(users.firstName, `%${search}%`),
      ilike(users.lastName, `%${search}%`),
    ];
    // Only admins may search by email to prevent peer email harvesting.
    if (req.user?.role === "admin") {
      searchConditions.push(ilike(users.email, `%${search}%`));
    }
    baseConditions.push(or(...searchConditions) as ReturnType<typeof eq>);
  }

  // Scan in batches, applying entitlement filtering per batch, until
  // we have `limit` entitled rows + 1 sentinel. Capped to bound the
  // worst case where almost every account is non-entitled.
  const MAX_SCAN_PAGES = 10;
  type DirectoryRow = { user: typeof users.$inferSelect; profile: typeof userProfiles.$inferSelect | null };
  const visibleRows: DirectoryRow[] = [];
  let scanCursor: Date | null = cursor ? new Date(cursor) : null;
  let exhausted = false;

  for (let page = 0; page < MAX_SCAN_PAGES && visibleRows.length <= limit; page++) {
    const conditions = [...baseConditions];
    if (scanCursor) conditions.push(lt(users.createdAt, scanCursor));

    const batch = await db
      .select({ user: users, profile: userProfiles })
      .from(users)
      .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
      .where(and(...conditions))
      .orderBy(desc(users.createdAt))
      .limit(limit + 1);

    if (batch.length === 0) { exhausted = true; break; }

    const entitledIds = await filterEntitledUserIds(batch.map((r) => r.user.id));
    for (const r of batch) {
      if (entitledIds.has(r.user.id)) {
        visibleRows.push(r);
        if (visibleRows.length > limit) break;
      }
    }

    if (visibleRows.length > limit) break;
    if (batch.length < limit + 1) { exhausted = true; break; }
    scanCursor = batch[batch.length - 1].user.createdAt;
  }

  const hasMore = visibleRows.length > limit;
  const pageRows = hasMore ? visibleRows.slice(0, limit) : visibleRows;

  const enriched = await Promise.all(pageRows.map(async (r) => {
    const [assignments, resolvedProfile] = await Promise.all([
      db.select({ role: memberRoles })
        .from(userRoleAssignments)
        .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
        .where(and(eq(userRoleAssignments.userId, r.user.id), eq(userRoleAssignments.isActive, true))),
      buildProfileResponse(r.profile),
    ]);

    const isAdmin = req.user?.role === "admin";
    return {
      id: r.user.id,
      ...(isAdmin ? { email: r.user.email } : {}),
      username: r.user.username,
      role: r.user.role,
      firstName: r.user.firstName,
      lastName: r.user.lastName,
      isActive: r.user.isActive,
      ...(isAdmin ? { twoFactorEnabled: r.user.twoFactorEnabled } : {}),
      createdAt: r.user.createdAt.toISOString(),
      profile: resolvedProfile,
      roles: assignments.map((a) => a.role).filter(Boolean).map((role) => ({
        ...role,
        createdAt: role!.createdAt.toISOString(),
      })),
    };
  }));

  // Cursor is the last returned row's createdAt; next page uses
  // `lt(createdAt, cursor)` so no duplicates across pages.
  const lastReturned = enriched.at(-1);
  const nextCursor = hasMore && lastReturned
    ? encodeCursor(lastReturned.createdAt)
    : null;
  // Scan cap hit without filling the page → expose a fallback cursor
  // so the client can resume from the tail of the last scanned batch.
  const truncatedScan = !hasMore && !exhausted && visibleRows.length <= limit && scanCursor != null;
  const fallbackCursor = truncatedScan && scanCursor ? encodeCursor(scanCursor.toISOString()) : null;
  return res.json({
    data: enriched,
    nextCursor: nextCursor ?? fallbackCursor,
    hasMore: hasMore || truncatedScan,
  });
});

/**
 * GET /api/users/map — returns all members who have opted into the map with coordinates.
 * Includes roles for filtering. Lightweight payload for fast map rendering.
 */
router.get("/users/map", requireAuth, requireActiveSubscription, async (req, res) => {
  const blockedMap = await getBlockedUserIdsBi(req.user?.userId);
  const mapConditions = [
    eq(users.isActive, true),
    sql`${users.deletedAt} IS NULL`,
    sql`${users.bannedAt} IS NULL`,
    isNotNull(userProfiles.latitude),
    isNotNull(userProfiles.longitude),
    eq(userProfiles.showOnMap, true),
  ];
  if (blockedMap.size > 0) {
    mapConditions.push(sql`${users.id} NOT IN (${sql.join([...blockedMap].map((i) => sql`${i}`), sql`, `)})`);
  }
  const fetched = await db
    .select({ user: users, profile: userProfiles })
    .from(users)
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(and(...mapConditions));

  const entitledMapIds = await filterEntitledUserIds(fetched.map((r) => r.user.id));
  const rows = fetched.filter((r) => entitledMapIds.has(r.user.id));

  const memberIds = rows.map((r) => r.user.id);

  // Batch-fetch all role assignments for map members to avoid N+1
  const allAssignments = memberIds.length > 0
    ? await db
        .select({
          userId: userRoleAssignments.userId,
          roleId: memberRoles.id,
          roleName: memberRoles.name,
          roleColor: memberRoles.color,
        })
        .from(userRoleAssignments)
        .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
        .where(
          and(
            eq(userRoleAssignments.isActive, true),
            inArray(userRoleAssignments.userId, memberIds)
          )
        )
    : [];

  // Group roles by userId
  const rolesByUser = new Map<number, Array<{ id: number; name: string; color: string | null }>>();
  for (const a of allAssignments) {
    if (!a.roleId || !a.roleName) continue;
    const list = rolesByUser.get(a.userId) || [];
    list.push({ id: a.roleId, name: a.roleName, color: a.roleColor });
    rolesByUser.set(a.userId, list);
  }

  const members = await Promise.all(rows.map(async (r) => ({
    id: r.user.id,
    firstName: r.user.firstName,
    lastName: r.user.lastName,
    username: r.user.username,
    avatarUrl: await resolveMediaUrl(r.profile?.avatarUrl),
    bio: r.profile?.bio || null,
    location: r.profile?.location || null,
    latitude: r.profile!.latitude!,
    longitude: r.profile!.longitude!,
    createdAt: r.user.createdAt.toISOString(),
    roles: rolesByUser.get(r.user.id) || [],
  })));

  return ok(res, { members, total: members.length });
});

router.get("/users/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (isNaN(userId)) return error(res, "Invalid user ID", 400);

  const [row] = await db
    .select({ user: users, profile: userProfiles })
    .from(users)
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return error(res, "User not found", 404);
  if (row.user.deletedAt || row.user.bannedAt || row.user.deletionRequestedAt) return error(res, "User not found", 404);
  if (req.user) {
    const blockedFor = await getBlockedUserIdsBi(req.user.userId);
    if (blockedFor.has(userId)) return error(res, "User not available", 404);
  }
  // Admins bypass; everyone else can only resolve entitled members.
  if (req.user?.role !== "admin") {
    const entitled = await filterEntitledUserIds([userId]);
    if (!entitled.has(userId)) return error(res, "User not found", 404);
  }

  const assignments = await db.select({ role: memberRoles })
    .from(userRoleAssignments)
    .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
    .where(and(eq(userRoleAssignments.userId, userId), eq(userRoleAssignments.isActive, true)));

  const userEnrollments = await db
    .select({ enrollment: enrollments, courseName: topics.name })
    .from(enrollments)
    .leftJoin(topics, eq(enrollments.courseId, topics.id))
    .where(eq(enrollments.userId, userId));

  const isSelf = req.user?.userId === userId;
  const isAdminViewer = req.user?.role === "admin";
  const canSeeSensitive = isSelf || isAdminViewer;
  return ok(res, {
    id: row.user.id,
    ...(canSeeSensitive ? { email: row.user.email } : {}),
    username: row.user.username,
    role: row.user.role,
    firstName: row.user.firstName,
    lastName: row.user.lastName,
    isActive: row.user.isActive,
    ...(canSeeSensitive ? { twoFactorEnabled: row.user.twoFactorEnabled } : {}),
    createdAt: row.user.createdAt.toISOString(),
    profile: await buildProfileResponse(row.profile),
    roles: assignments.map((a) => a.role).filter(Boolean).map((role) => ({
      ...role,
      createdAt: role!.createdAt.toISOString(),
    })),
    courseEnrollments: userEnrollments.map((e) => ({
      id: e.enrollment.id,
      courseId: e.enrollment.courseId,
      courseName: e.courseName || "Unknown Course",
      status: e.enrollment.status,
      progress: e.enrollment.progress,
      completedAt: e.enrollment.completedAt?.toISOString() || null,
      enrolledAt: e.enrollment.createdAt.toISOString(),
    })),
  });
});

router.patch("/users/me/profile", requireAuth, async (req, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  // Apple App Review 1.2: pre-publication content filter on profile text
  // fields. `interests` is a `string[]` and must be flattened into the
  // moderation text — otherwise a banned term hidden inside a tag would
  // bypass the filter on profile updates.
  const interestsText = Array.isArray(parsed.data.interests)
    ? parsed.data.interests.filter((s): s is string => typeof s === "string").join(" ")
    : "";
  const profileText = [
    parsed.data.bio,
    parsed.data.location,
    parsed.data.lookingFor,
    parsed.data.haveToOffer,
    interestsText,
  ]
    .filter((s): s is string => typeof s === "string" && s.length > 0)
    .join(" ");
  const profileBlockedTerm = findBlockedTerm(profileText);
  if (profileBlockedTerm) {
    return respondContentBlocked(res, profileBlockedTerm);
  }

  const { latitude: clientLat, longitude: clientLng, interests, ...profileFields } = parsed.data;
  if (profileFields.avatarUrl) {
    profileFields.avatarUrl = normalizeMediaPath(objectStorageService.normalizeObjectEntityPath(profileFields.avatarUrl));
  }
  if (profileFields.introVideoUrl) {
    profileFields.introVideoUrl = normalizeMediaPath(objectStorageService.normalizeObjectEntityPath(profileFields.introVideoUrl));
  }

  // Fetch existing profile before the ownership check so we can compare.
  const [existing] = await db.select().from(userProfiles).where(eq(userProfiles.userId, req.user!.userId)).limit(1);

  // Write-time ownership check: prevent linking another user's private media to
  // this profile. Only validate paths that are genuinely NEW — i.e. different from
  // what is already stored in this user's profile. Retaining an existing avatar or
  // intro video that was set via a prior authenticated upload is always allowed
  // without requiring an ownership record, because no new object is being attached.
  const existingAvatar = existing?.avatarUrl ?? null;
  const existingIntro = existing?.introVideoUrl ?? null;
  const mediaPathsToCheck = [
    profileFields.avatarUrl !== existingAvatar ? profileFields.avatarUrl : null,
    profileFields.introVideoUrl !== existingIntro ? profileFields.introVideoUrl : null,
  ].filter(Boolean);
  if (mediaPathsToCheck.length > 0) {
    const ownershipErr = await rejectUnownedPrivateMediaUrls(mediaPathsToCheck, req.user!.userId, req.user!.role);
    if (ownershipErr) return error(res, ownershipErr, 403);
  }

  const updateData: Record<string, unknown> = { ...profileFields, updatedAt: new Date() };
  if (interests !== undefined) {
    updateData.interests = JSON.stringify(interests);
  }

  const hasValidClientCoords =
    clientLat !== undefined && clientLat !== null &&
    clientLng !== undefined && clientLng !== null &&
    Math.abs(clientLat) <= 90 && Math.abs(clientLng) <= 180;

  const locationChanged =
    parsed.data.location !== undefined &&
    parsed.data.location !== (existing?.location || "");

  if (hasValidClientCoords && parsed.data.location && parsed.data.location.trim() !== "") {
    updateData.latitude = Math.round(clientLat * 1000) / 1000;
    updateData.longitude = Math.round(clientLng * 1000) / 1000;
  } else if (locationChanged) {
    if (!parsed.data.location || parsed.data.location.trim() === "") {
      updateData.latitude = null;
      updateData.longitude = null;
    } else {
      const geo = await geocodeLocation(parsed.data.location);
      if (geo) {
        updateData.latitude = Math.round(geo.latitude * 1000) / 1000;
        updateData.longitude = Math.round(geo.longitude * 1000) / 1000;
      }
    }
  }

  if (existing) {
    await db.update(userProfiles)
      .set(updateData)
      .where(eq(userProfiles.userId, req.user!.userId));
  } else {
    await db.insert(userProfiles).values({
      userId: req.user!.userId,
      ...updateData,
    });
  }

  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, req.user!.userId)).limit(1);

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
    profile: await buildProfileResponse(profile),
  });
});

/**
 * POST /api/users/me/onboarding/complete
 * Idempotent: marks the new-member onboarding wizard as complete by setting
 * `userProfiles.onboardingCompletedAt` to now() if it was previously NULL.
 *
 * Implemented as an atomic INSERT ... ON CONFLICT DO UPDATE so two
 * concurrent first-time calls cannot race on a unique constraint failure
 * and return 500. The COALESCE preserves an already-set timestamp so a
 * second call is a true no-op.
 *
 * Returns the resulting timestamp either way so the client can update its
 * cached /auth/me response without a refetch.
 */
router.post("/users/me/onboarding/complete", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const now = new Date();
  const [row] = await db.insert(userProfiles)
    .values({ userId, onboardingCompletedAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: {
        onboardingCompletedAt: sql`COALESCE(${userProfiles.onboardingCompletedAt}, EXCLUDED.onboarding_completed_at)`,
        updatedAt: sql`CASE WHEN ${userProfiles.onboardingCompletedAt} IS NULL THEN EXCLUDED.updated_at ELSE ${userProfiles.updatedAt} END`,
      },
    })
    .returning({ onboardingCompletedAt: userProfiles.onboardingCompletedAt });

  const stamped = row?.onboardingCompletedAt ?? now;
  // Validate the response shape against the generated OpenAPI Zod schema so
  // any future drift between the server and the contract surfaces here
  // instead of leaking out as a silent client-side mismatch.
  const parsed = CompleteOnboardingResponse.parse({
    data: { onboardingCompletedAt: stamped },
  });
  return ok(res, { onboardingCompletedAt: parsed.data.onboardingCompletedAt.toISOString() });
});

const inviteSchema = z.object({
  email: z.string().email(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
});

router.post("/users/invite", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { email, firstName, lastName } = parsed.data;

  const [existing] = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (existing) {
    return error(res, "A user with this email already exists", 409);
  }

  const [existingInvite] = await db.select().from(invites)
    .where(and(eq(invites.email, email.toLowerCase()), eq(invites.status, "pending")))
    .limit(1);
  if (existingInvite && existingInvite.expiresAt > new Date()) {
    return error(res, "A pending invite already exists for this email", 409);
  }

  const inviteToken = generateId();
  const tokenHash = hashToken(inviteToken);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await db.insert(invites).values({
    email: email.toLowerCase(),
    firstName: firstName || null,
    lastName: lastName || null,
    tokenHash,
    invitedBy: req.user!.userId,
    expiresAt,
  });

  const appUrl = getAppUrl();
  const inviteLink = `${appUrl}/auth/register?invite=${inviteToken}`;

  console.log(`[users] Invite requested for ${email} by user ${req.user!.userId}; sending via ${process.env.EMAIL_FROM || "default sender"} to link ${appUrl}`);

  let emailSent = false;
  try {
    const { sendInviteEmail } = await import("../services/email");
    emailSent = await sendInviteEmail(email, inviteLink, firstName);
    if (!emailSent) {
      console.error(`[users] Invite email for ${email} was NOT sent. Check SENDGRID_API_KEY, EMAIL_FROM verified sender, and SendGrid response above.`);
    } else {
      console.log(`[users] Invite email accepted by SendGrid for ${email}.`);
    }
  } catch (err) {
    console.error(`[users] Exception while sending invite email to ${email}:`, err);
  }

  return ok(res, {
    inviteLink,
    emailSent,
    message: emailSent ? "Invite sent successfully." : "Invite created. Configure SendGrid to enable email delivery.",
  }, 201);
});

router.get("/users/me/appearance", requireAuth, async (req, res) => {
  const [profile] = await db
    .select({ themePreference: userProfiles.themePreference })
    .from(userProfiles)
    .where(eq(userProfiles.userId, req.user!.userId))
    .limit(1);
  return ok(res, { themePreference: profile?.themePreference ?? "system" });
});

router.patch("/users/me/appearance", requireAuth, async (req, res) => {
  const schema = z.object({
    themePreference: z.enum(["system", "light", "dark"]),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return error(res, "Invalid theme preference", 400);

  await db
    .insert(userProfiles)
    .values({ userId: req.user!.userId, themePreference: parsed.data.themePreference })
    .onConflictDoUpdate({
      target: userProfiles.userId,
      set: { themePreference: parsed.data.themePreference },
    });

  return ok(res, { themePreference: parsed.data.themePreference });
});

export default router;
