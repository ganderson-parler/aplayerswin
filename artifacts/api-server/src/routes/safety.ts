import { Router, type IRouter } from "express";
import { eq, and, desc, sql } from "drizzle-orm";
import { z } from "zod";
import bcrypt from "bcrypt";
import { db } from "@workspace/db";
import {
  userBlocks,
  contentHides,
  contentReports,
  legalDocumentVersions,
  legalDocumentAcceptances,
  users,
  userProfiles,
  cards,
  cardComments,
  messages,
} from "@workspace/db/schema";
import { requireAuth, invalidateAccountStateCache } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { getBlockedUserIdsBi, generateTicketCode } from "../shared/safety";
import { resolveMediaUrl } from "../lib/objectStorage";

const router: IRouter = Router();

// Discriminator for the unified legal_document_versions table. Constrained
// here in the application layer rather than via a CHECK constraint so we
// can add new document kinds (e.g. "cookies") without a DB migration.
const LEGAL_KINDS = ["coc", "terms", "privacy"] as const;
type LegalKind = (typeof LEGAL_KINDS)[number];
const legalKindSchema = z.enum(LEGAL_KINDS);

// ─── Blocks ────────────────────────────────────────────────────────────────

router.get("/safety/blocks", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const rows = await db
    .select({
      id: userBlocks.id,
      blockedId: userBlocks.blockedId,
      createdAt: userBlocks.createdAt,
      username: users.username,
      firstName: users.firstName,
      lastName: users.lastName,
      avatarUrl: userProfiles.avatarUrl,
    })
    .from(userBlocks)
    .innerJoin(users, eq(userBlocks.blockedId, users.id))
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(eq(userBlocks.blockerId, userId))
    .orderBy(desc(userBlocks.createdAt));

  const enriched = await Promise.all(
    rows.map(async (r) => ({
      id: r.blockedId,
      blockedAt: r.createdAt.toISOString(),
      username: r.username,
      firstName: r.firstName,
      lastName: r.lastName,
      avatarUrl: await resolveMediaUrl(r.avatarUrl),
    })),
  );
  return ok(res, enriched);
});

router.get("/safety/blocks/status/:userId", requireAuth, async (req, res) => {
  const meId = req.user!.userId;
  const otherId = parseInt(req.params.userId, 10);
  if (isNaN(otherId)) return error(res, "Invalid id", 400);
  const rows = await db
    .select({ blockerId: userBlocks.blockerId, blockedId: userBlocks.blockedId })
    .from(userBlocks)
    .where(
      sql`(${userBlocks.blockerId} = ${meId} AND ${userBlocks.blockedId} = ${otherId})
        OR (${userBlocks.blockerId} = ${otherId} AND ${userBlocks.blockedId} = ${meId})`,
    );
  const iBlocked = rows.some((r) => r.blockerId === meId);
  const theyBlocked = rows.some((r) => r.blockerId === otherId);
  return ok(res, { iBlocked, theyBlocked });
});

const blockSchema = z.object({ blockedId: z.number().int().positive() });

router.post("/safety/blocks", requireAuth, async (req, res) => {
  const parsed = blockSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const { blockedId } = parsed.data;
  if (blockedId === userId) return error(res, "Cannot block yourself", 400);

  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, blockedId)).limit(1);
  if (!target) return error(res, "User not found", 404);

  await db
    .insert(userBlocks)
    .values({ blockerId: userId, blockedId })
    .onConflictDoNothing();

  return ok(res, { blockedId, blocked: true });
});

router.delete("/safety/blocks/:blockedId", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const blockedId = parseInt(req.params.blockedId, 10);
  if (isNaN(blockedId)) return error(res, "Invalid id", 400);

  await db
    .delete(userBlocks)
    .where(and(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, blockedId)));

  return ok(res, { blockedId, blocked: false });
});

// ─── Hides (per-viewer only) ───────────────────────────────────────────────

const hideSchema = z.object({
  targetType: z.enum(["card", "comment", "user", "message"]),
  targetId: z.string().min(1),
});

router.get("/safety/hides", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const rows = await db
    .select()
    .from(contentHides)
    .where(eq(contentHides.userId, userId))
    .orderBy(desc(contentHides.createdAt));
  return ok(
    res,
    rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  );
});

router.post("/safety/hides", requireAuth, async (req, res) => {
  const parsed = hideSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const userId = req.user!.userId;
  await db
    .insert(contentHides)
    .values({ userId, targetType: parsed.data.targetType, targetId: parsed.data.targetId })
    .onConflictDoNothing();
  return ok(res, { hidden: true });
});

router.delete("/safety/hides", requireAuth, async (req, res) => {
  const parsed = hideSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const userId = req.user!.userId;
  await db
    .delete(contentHides)
    .where(
      and(
        eq(contentHides.userId, userId),
        eq(contentHides.targetType, parsed.data.targetType),
        eq(contentHides.targetId, parsed.data.targetId),
      ),
    );
  return ok(res, { hidden: false });
});

// ─── Reports ───────────────────────────────────────────────────────────────

const REPORT_REASONS = [
  "spam",
  "harassment",
  "hate_speech",
  "violence",
  "sexual_content",
  "self_harm",
  "impersonation",
  "illegal",
  "other",
] as const;

const reportSchema = z.object({
  targetType: z.enum(["card", "comment", "message", "user", "profile"]),
  targetId: z.string().min(1),
  reason: z.enum(REPORT_REASONS),
  details: z.string().max(2000).optional(),
});

router.post("/safety/reports", requireAuth, async (req, res) => {
  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const { targetType, targetId, reason, details } = parsed.data;

  let targetAuthorId: number | null = null;
  try {
    if (targetType === "card") {
      const [c] = await db.select({ authorId: cards.authorId }).from(cards).where(eq(cards.id, targetId)).limit(1);
      targetAuthorId = c?.authorId ?? null;
    } else if (targetType === "comment") {
      const id = parseInt(targetId, 10);
      if (!isNaN(id)) {
        const [c] = await db.select({ authorId: cardComments.authorId }).from(cardComments).where(eq(cardComments.id, id)).limit(1);
        targetAuthorId = c?.authorId ?? null;
      }
    } else if (targetType === "message") {
      const [m] = await db.select({ senderId: messages.senderId }).from(messages).where(eq(messages.id, targetId)).limit(1);
      targetAuthorId = m?.senderId ?? null;
    } else if (targetType === "user" || targetType === "profile") {
      const id = parseInt(targetId, 10);
      if (!isNaN(id)) targetAuthorId = id;
    }
  } catch {
    // ignore — admin can still triage with targetType+targetId
  }

  let ticketCode = generateTicketCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const [created] = await db
        .insert(contentReports)
        .values({
          ticketCode,
          reporterId: userId,
          targetType,
          targetId,
          targetAuthorId,
          reason,
          details: details || null,
        })
        .returning();
      return ok(res, { ticketCode: created.ticketCode, state: created.state }, 201);
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        ticketCode = generateTicketCode();
        continue;
      }
      throw err;
    }
  }
  return error(res, "Could not generate report ticket", 500);
});

router.get("/safety/reports/mine", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const rows = await db
    .select()
    .from(contentReports)
    .where(eq(contentReports.reporterId, userId))
    .orderBy(desc(contentReports.createdAt))
    .limit(50);
  return ok(
    res,
    rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() || null,
    })),
  );
});

// ─── Generalized legal documents (CoC, Terms, Privacy) ─────────────────────

/**
 * Public read of the current published version of `kind`. Returns `null`
 * (with HTTP 200) when nothing has been published yet so the client can
 * fall back to its bundled copy without treating it as an error. This is
 * the contract the Subscribe screen and the static /legal/* pages depend
 * on (task #238 — never surface a destructive banner above Subscribe).
 */
router.get("/legal/:kind", async (req, res) => {
  const parsed = legalKindSchema.safeParse(req.params.kind);
  if (!parsed.success) return error(res, "Unknown legal document kind", 404);
  const kind = parsed.data;

  const [current] = await db
    .select()
    .from(legalDocumentVersions)
    .where(and(eq(legalDocumentVersions.kind, kind), eq(legalDocumentVersions.isCurrent, 1)))
    .orderBy(desc(legalDocumentVersions.publishedAt))
    .limit(1);
  if (!current) return ok(res, null);
  return ok(res, {
    kind,
    version: current.version,
    body: current.body,
    publishedAt: current.publishedAt.toISOString(),
  });
});

const acceptSchema = z.object({ version: z.string().min(1).max(32) });

router.post("/legal/:kind/accept", requireAuth, async (req, res) => {
  const parsedKind = legalKindSchema.safeParse(req.params.kind);
  if (!parsedKind.success) return error(res, "Unknown legal document kind", 404);
  const parsed = acceptSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const userId = req.user!.userId;
  const kind = parsedKind.data;

  const [version] = await db
    .select()
    .from(legalDocumentVersions)
    .where(
      and(
        eq(legalDocumentVersions.kind, kind),
        eq(legalDocumentVersions.version, parsed.data.version),
      ),
    )
    .limit(1);
  if (!version) return error(res, "Unknown version", 404);

  const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || null;
  await db
    .insert(legalDocumentAcceptances)
    .values({ userId, kind, version: parsed.data.version, ipAddress: ip })
    .onConflictDoNothing();

  return ok(res, { accepted: true, kind, version: parsed.data.version });
});

// ─── Code of Conduct compatibility shims ───────────────────────────────────
// Older mobile bundles still call /safety/code-of-conduct{,/status,/accept}
// and /safety/code-of-conduct/versions. Keep these alive as thin
// translations to /legal/coc so a stale TestFlight build keeps working
// across the rename. New clients should prefer /legal/:kind.

router.get("/safety/code-of-conduct", async (_req, res) => {
  const [current] = await db
    .select()
    .from(legalDocumentVersions)
    .where(and(eq(legalDocumentVersions.kind, "coc"), eq(legalDocumentVersions.isCurrent, 1)))
    .orderBy(desc(legalDocumentVersions.publishedAt))
    .limit(1);
  if (!current) return ok(res, null);
  return ok(res, {
    version: current.version,
    body: current.body,
    publishedAt: current.publishedAt.toISOString(),
  });
});

router.get("/safety/code-of-conduct/status", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const [current] = await db
    .select()
    .from(legalDocumentVersions)
    .where(and(eq(legalDocumentVersions.kind, "coc"), eq(legalDocumentVersions.isCurrent, 1)))
    .orderBy(desc(legalDocumentVersions.publishedAt))
    .limit(1);
  if (!current) return ok(res, { needsAcceptance: false, currentVersion: null });

  const [accepted] = await db
    .select()
    .from(legalDocumentAcceptances)
    .where(
      and(
        eq(legalDocumentAcceptances.userId, userId),
        eq(legalDocumentAcceptances.kind, "coc"),
        eq(legalDocumentAcceptances.version, current.version),
      ),
    )
    .limit(1);

  return ok(res, {
    needsAcceptance: !accepted,
    currentVersion: current.version,
    body: current.body,
  });
});

router.post("/safety/code-of-conduct/accept", requireAuth, async (req, res) => {
  const parsed = acceptSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const userId = req.user!.userId;

  const [version] = await db
    .select()
    .from(legalDocumentVersions)
    .where(
      and(
        eq(legalDocumentVersions.kind, "coc"),
        eq(legalDocumentVersions.version, parsed.data.version),
      ),
    )
    .limit(1);
  if (!version) return error(res, "Unknown version", 404);

  const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || null;
  await db
    .insert(legalDocumentAcceptances)
    .values({ userId, kind: "coc", version: parsed.data.version, ipAddress: ip })
    .onConflictDoNothing();

  return ok(res, { accepted: true, version: parsed.data.version });
});

router.get("/safety/code-of-conduct/versions", async (_req, res) => {
  const rows = await db
    .select({
      version: legalDocumentVersions.version,
      publishedAt: legalDocumentVersions.publishedAt,
      isCurrent: legalDocumentVersions.isCurrent,
    })
    .from(legalDocumentVersions)
    .where(eq(legalDocumentVersions.kind, "coc"))
    .orderBy(desc(legalDocumentVersions.publishedAt));
  return ok(
    res,
    rows.map((r) => ({
      version: r.version,
      publishedAt: r.publishedAt.toISOString(),
      isCurrent: r.isCurrent === 1,
    })),
  );
});

// ─── Account deletion (soft + 7-day grace) ─────────────────────────────────

const deletionSchema = z.object({
  password: z.string().min(1),
  confirmation: z.literal("DELETE"),
});

router.post("/safety/account/delete", requireAuth, async (req, res) => {
  const parsed = deletionSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Type DELETE and your password to confirm.", 400);

  const userId = req.user!.userId;
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return error(res, "User not found", 404);

  const passOk = await bcrypt.compare(parsed.data.password, user.passwordHash);
  if (!passOk) return error(res, "Password does not match.", 403);

  const now = new Date();
  const hardDeleteAfter = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  const [profile] = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  const snapshot = {
    user: {
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
    },
    profile: profile
      ? {
          bio: profile.bio,
          avatarUrl: profile.avatarUrl,
          location: profile.location,
          website: profile.website,
          latitude: profile.latitude,
          longitude: profile.longitude,
          showOnMap: profile.showOnMap,
          introVideoUrl: profile.introVideoUrl,
          interests: profile.interests,
          lookingFor: profile.lookingFor,
          haveToOffer: profile.haveToOffer,
          instagramUrl: profile.instagramUrl,
          twitterUrl: profile.twitterUrl,
          linkedinUrl: profile.linkedinUrl,
        }
      : null,
  };

  const anonUsername = `deleted-${userId}-${now.getTime()}`;

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        deletionRequestedAt: now,
        isActive: false,
        deletionSnapshot: snapshot,
        firstName: null,
        lastName: null,
        username: anonUsername,
      })
      .where(eq(users.id, userId));
    if (profile) {
      await tx
        .update(userProfiles)
        .set({
          bio: null,
          avatarUrl: null,
          location: null,
          website: null,
          latitude: null,
          longitude: null,
          showOnMap: false,
          introVideoUrl: null,
          interests: null,
          lookingFor: null,
          haveToOffer: null,
          instagramUrl: null,
          twitterUrl: null,
          linkedinUrl: null,
        })
        .where(eq(userProfiles.userId, userId));
    }
  });
  invalidateAccountStateCache(userId);

  return ok(res, {
    deleted: true,
    requestedAt: now.toISOString(),
    hardDeleteAfter: hardDeleteAfter.toISOString(),
    message:
      "Your account has been deactivated and your profile is no longer visible. It will be permanently removed in 7 days. You can sign in within that window to cancel and restore your profile.",
  });
});

router.post("/safety/account/delete/cancel", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return error(res, "User not found", 404);
  if (user.deletedAt) return error(res, "Account has already been deleted.", 410);
  if (!user.deletionRequestedAt) return ok(res, { canceled: false });

  const snap = user.deletionSnapshot as null | {
    user?: { username?: string | null; firstName?: string | null; lastName?: string | null };
    profile?: Record<string, unknown> | null;
  };

  let restoredUsername: string | null = snap?.user?.username ?? null;
  if (restoredUsername) {
    const [taken] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, restoredUsername), sql`${users.id} != ${userId}`))
      .limit(1);
    if (taken) {
      restoredUsername = `${restoredUsername}-${userId}`;
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        deletionRequestedAt: null,
        isActive: true,
        deletionSnapshot: null,
        firstName: snap?.user?.firstName ?? null,
        lastName: snap?.user?.lastName ?? null,
        username: restoredUsername,
      })
      .where(eq(users.id, userId));
    if (snap?.profile) {
      await tx
        .update(userProfiles)
        .set(snap.profile)
        .where(eq(userProfiles.userId, userId));
    }
  });
  invalidateAccountStateCache(userId);

  return ok(res, { canceled: true, username: restoredUsername });
});

router.get("/safety/account/delete/status", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const [u] = await db
    .select({ deletionRequestedAt: users.deletionRequestedAt, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u) return error(res, "User not found", 404);
  return ok(res, {
    deletionRequestedAt: u.deletionRequestedAt?.toISOString() || null,
    deletedAt: u.deletedAt?.toISOString() || null,
    hardDeleteAfter: u.deletionRequestedAt
      ? new Date(u.deletionRequestedAt.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
      : null,
  });
});

export default router;
export { getBlockedUserIdsBi };
