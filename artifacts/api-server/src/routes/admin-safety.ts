import { Router, type IRouter } from "express";
import { eq, and, desc, count, sql, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  contentReports,
  cards,
  cardComments,
  messages,
  users,
  roleAuditLog,
} from "@workspace/db/schema";
import { requireAuth, requireRole, invalidateAccountStateCache } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { sendModerationActionEmail } from "../services/email";

const router: IRouter = Router();

// GET /admin/reports — paginated queue (filter by state, reason, target type)
router.get("/admin/reports", requireAuth, requireRole("admin"), async (req, res) => {
  const state = String(req.query.state || "pending");
  const reason = req.query.reason ? String(req.query.reason) : null;
  const targetType = req.query.targetType ? String(req.query.targetType) : null;
  const conditions = [];
  if (state !== "all") conditions.push(eq(contentReports.state, state));
  if (reason) conditions.push(eq(contentReports.reason, reason));
  if (targetType) conditions.push(eq(contentReports.targetType, targetType));

  const limitParam = parseInt(String(req.query.limit || "30"), 10);
  const limit = Math.min(Math.max(limitParam, 1), 100);

  const rows = await db
    .select()
    .from(contentReports)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(contentReports.createdAt))
    .limit(limit);

  const reporterIds = [...new Set(rows.map((r) => r.reporterId).filter((x): x is number => !!x))];
  const authorIds = [...new Set(rows.map((r) => r.targetAuthorId).filter((x): x is number => !!x))];
  const ids = [...new Set([...reporterIds, ...authorIds])];

  const userMap = new Map<number, { username: string | null; firstName: string | null; lastName: string | null; email: string }>();
  if (ids.length > 0) {
    const us = await db
      .select({ id: users.id, username: users.username, firstName: users.firstName, lastName: users.lastName, email: users.email })
      .from(users)
      .where(inArray(users.id, ids));
    for (const u of us) userMap.set(u.id, u);
  }

  // Counts
  const [pending] = await db.select({ c: count() }).from(contentReports).where(eq(contentReports.state, "pending"));
  const [resolved] = await db.select({ c: count() }).from(contentReports).where(eq(contentReports.state, "resolved"));
  const [dismissed] = await db.select({ c: count() }).from(contentReports).where(eq(contentReports.state, "dismissed"));

  return ok(res, {
    counts: { pending: pending.c, resolved: resolved.c, dismissed: dismissed.c },
    reports: rows.map((r) => ({
      id: r.id,
      ticketCode: r.ticketCode,
      reporterId: r.reporterId,
      reporter: r.reporterId ? userMap.get(r.reporterId) || null : null,
      targetType: r.targetType,
      targetId: r.targetId,
      targetAuthorId: r.targetAuthorId,
      targetAuthor: r.targetAuthorId ? userMap.get(r.targetAuthorId) || null : null,
      reason: r.reason,
      details: r.details,
      state: r.state,
      resolutionAction: r.resolutionAction,
      resolutionNotes: r.resolutionNotes,
      reviewerId: r.reviewerId,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() || null,
    })),
  });
});

// GET /admin/reports/:id — single report with rendered content snapshot
router.get("/admin/reports/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return error(res, "Invalid id", 400);

  const [r] = await db.select().from(contentReports).where(eq(contentReports.id, id)).limit(1);
  if (!r) return error(res, "Report not found", 404);

  // Snapshot the offending content
  let contentSnapshot: Record<string, unknown> | null = null;
  if (r.targetType === "card") {
    const [c] = await db.select().from(cards).where(eq(cards.id, r.targetId)).limit(1);
    if (c) contentSnapshot = { type: "card", title: c.title, content: c.content, mediaUrls: c.mediaUrls, status: c.status };
  } else if (r.targetType === "comment") {
    const cid = parseInt(r.targetId, 10);
    if (!isNaN(cid)) {
      const [c] = await db.select().from(cardComments).where(eq(cardComments.id, cid)).limit(1);
      if (c) contentSnapshot = { type: "comment", content: c.content, cardId: c.cardId };
    }
  } else if (r.targetType === "message") {
    const [m] = await db.select().from(messages).where(eq(messages.id, r.targetId)).limit(1);
    if (m) contentSnapshot = { type: "message", content: m.content, mediaUrl: m.mediaUrl, conversationId: m.conversationId };
  }

  const reporter = r.reporterId
    ? (await db.select({ id: users.id, username: users.username, firstName: users.firstName, lastName: users.lastName, email: users.email }).from(users).where(eq(users.id, r.reporterId)).limit(1))[0]
    : null;
  const targetAuthor = r.targetAuthorId
    ? (await db.select({ id: users.id, username: users.username, firstName: users.firstName, lastName: users.lastName, email: users.email, warnCount: users.warnCount, suspendedUntil: users.suspendedUntil, bannedAt: users.bannedAt }).from(users).where(eq(users.id, r.targetAuthorId)).limit(1))[0]
    : null;

  // Reviewer context: prior reports filed against the same author (excluding
  // the one being viewed) so the moderator can spot repeat offenders.
  let priorReports: Array<{ id: number; ticketCode: string; reason: string; state: string; createdAt: string; resolutionAction: string | null }> = [];
  let priorReportCount = 0;
  if (r.targetAuthorId) {
    const priors = await db
      .select({
        id: contentReports.id,
        ticketCode: contentReports.ticketCode,
        reason: contentReports.reason,
        state: contentReports.state,
        createdAt: contentReports.createdAt,
        resolutionAction: contentReports.resolutionAction,
      })
      .from(contentReports)
      .where(and(eq(contentReports.targetAuthorId, r.targetAuthorId), sql`${contentReports.id} != ${r.id}`))
      .orderBy(desc(contentReports.createdAt))
      .limit(10);
    priorReports = priors.map((p) => ({
      id: p.id,
      ticketCode: p.ticketCode,
      reason: p.reason,
      state: p.state,
      createdAt: p.createdAt.toISOString(),
      resolutionAction: p.resolutionAction,
    }));
    const [cnt] = await db
      .select({ c: count() })
      .from(contentReports)
      .where(and(eq(contentReports.targetAuthorId, r.targetAuthorId), sql`${contentReports.id} != ${r.id}`));
    priorReportCount = cnt?.c ?? 0;
  }

  return ok(res, {
    id: r.id,
    ticketCode: r.ticketCode,
    reporter,
    targetType: r.targetType,
    targetId: r.targetId,
    targetAuthor,
    reason: r.reason,
    details: r.details,
    state: r.state,
    resolutionAction: r.resolutionAction,
    resolutionNotes: r.resolutionNotes,
    contentSnapshot,
    priorReports,
    priorReportCount,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() || null,
  });
});

const actionSchema = z.object({
  action: z.enum(["dismiss", "remove_content", "warn_user", "suspend_user", "ban_user"]),
  notes: z.string().max(2000).optional(),
  suspendDays: z.number().int().min(1).max(365).optional(),
});

router.post("/admin/reports/:id/action", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return error(res, "Invalid id", 400);
  const parsed = actionSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);
  const adminId = req.user!.userId;
  const { action, notes, suspendDays } = parsed.data;

  const [r] = await db.select().from(contentReports).where(eq(contentReports.id, id)).limit(1);
  if (!r) return error(res, "Report not found", 404);
  if (r.state !== "pending") return error(res, "Report already resolved", 400);

  const now = new Date();
  let summary = "";

  // 1. Hide / soft-delete the offending content if requested
  if (action === "remove_content") {
    if (r.targetType === "card") {
      await db.update(cards).set({ status: "deleted", updatedAt: now }).where(eq(cards.id, r.targetId));
      summary = "Content removed";
    } else if (r.targetType === "comment") {
      const cid = parseInt(r.targetId, 10);
      if (!isNaN(cid)) {
        await db.delete(cardComments).where(eq(cardComments.id, cid));
        summary = "Comment removed";
      }
    } else if (r.targetType === "message") {
      await db
        .update(messages)
        .set({ deletedAt: now, content: null, mediaUrl: null, shareRef: null, isPinnedInConversation: false })
        .where(eq(messages.id, r.targetId));
      summary = "Message removed";
    } else {
      summary = "Content not removable (user/profile)";
    }
  }

  // 2. Sanction the author
  if ((action === "warn_user" || action === "suspend_user" || action === "ban_user") && r.targetAuthorId) {
    if (action === "warn_user") {
      await db
        .update(users)
        .set({ warnedAt: now, warnCount: sql`${users.warnCount} + 1` })
        .where(eq(users.id, r.targetAuthorId));
      summary = "User warned";
    } else if (action === "suspend_user") {
      const days = suspendDays ?? 7;
      const until = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
      await db
        .update(users)
        .set({ suspendedUntil: until, isActive: false })
        .where(eq(users.id, r.targetAuthorId));
      summary = `User suspended ${days} day(s)`;
    } else if (action === "ban_user") {
      await db
        .update(users)
        .set({ bannedAt: now, isActive: false })
        .where(eq(users.id, r.targetAuthorId));
      summary = "User banned";
    }
    // Drop the auth-middleware cache for this user so the sanction is
    // effective immediately, not 30 s later.
    invalidateAccountStateCache(r.targetAuthorId);
  }

  // 3. Mark the report resolved
  const finalState = action === "dismiss" ? "dismissed" : "resolved";
  await db
    .update(contentReports)
    .set({
      state: finalState,
      resolutionAction: action,
      resolutionNotes: notes || summary || null,
      reviewerId: adminId,
      resolvedAt: now,
    })
    .where(eq(contentReports.id, id));

  // 4. Audit log. `userId` (the subject of the moderation) is nullable in the
  // schema and must remain so — reports about content with no resolvable
  // author (legacy data, deleted accounts) would otherwise insert userId=0,
  // violating the FK to users.id and failing the request after we've already
  // mutated content/user/report state above.
  await db.insert(roleAuditLog).values({
    userId: r.targetAuthorId ?? null,
    performedBy: adminId,
    action: `moderation_${action}`,
    metadata: {
      reportId: r.id,
      ticketCode: r.ticketCode,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      notes: notes || null,
      suspendDays: suspendDays ?? null,
    },
  });

  // 5. Notify the author (do not name reporter)
  if (r.targetAuthorId && (action === "remove_content" || action === "warn_user" || action === "suspend_user" || action === "ban_user")) {
    const [u] = await db.select({ email: users.email, firstName: users.firstName }).from(users).where(eq(users.id, r.targetAuthorId)).limit(1);
    if (u && !u.email.endsWith("@deleted.invalid")) {
      sendModerationActionEmail(u.email, action, u.firstName, notes ?? null).catch(() => {});
    }
  }

  return ok(res, { resolved: true, action, state: finalState, summary });
});

export default router;
