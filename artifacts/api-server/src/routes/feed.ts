import { Router, type IRouter } from "express";
import { eq, ne, desc, asc, lt, and, sql, count, ilike, inArray, isNull } from "drizzle-orm";
import { db } from "@workspace/db";
import { topics, cards, cardComments, cardInteractions, users, userProfiles, memberRoles, userRoleAssignments, productPurchases, appSettings } from "@workspace/db/schema";
import { requireAuth, optionalAuth } from "../shared/auth";
import { requireRole } from "../shared/auth";
import { requireActiveSubscription } from "../shared/subscription-gate";
import { ok, error, generateId, slugify } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { assertValidTransition } from "../shared/state-machine";
import { buildGateContext, checkCardAccess, getUserComplimentaryAccess } from "../shared/content-gate";
import { buildPlanGateMap, getUserActivePlanIds, hasAccessToGatedContent, getPlanNamesForIds } from "../shared/plan-gate";
import { resolveMediaUrl, resolveMediaUrls } from "../lib/objectStorage";
import { rejectUnownedPrivateMediaUrls } from "../shared/objectOwnership";
import { z } from "zod";
import { createNotification } from "../shared/notifications";
import { getBlockedUserIdsBi, getHiddenTargets, getRemovedUserIds } from "../shared/safety";
import { findBlockedTerm, respondContentBlocked } from "../lib/content-filter";

const router: IRouter = Router();

const createTopicSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  type: z.enum(["general", "course", "group", "channel"]).default("general"),
  privacy: z.enum(["public", "private", "invite_only"]).default("public"),
  postingRoleIds: z.array(z.number().int()).optional(),
});

const updateTopicSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  privacy: z.enum(["public", "private", "invite_only"]).optional(),
  postingRoleIds: z.array(z.number().int()).optional(),
  sortOrder: z.number().int().optional(),
});

const reorderTopicsSchema = z.object({
  topicIds: z.array(z.string()).min(1),
});

// Product metadata validated when type is 'product'
const productMetadataSchema = z.object({
  price: z.number().int().min(1),
  inventory: z.number().int().min(0).nullable().optional(),
  stripePriceId: z.string().optional(),
  purchaseCount: z.number().int().default(0),
});

const createCardSchema = z.object({
  topicId: z.string(),
  type: z.enum(["post", "event", "poll", "product"]),
  title: z.string().optional().default(""),
  content: z.string().optional(),
  mediaUrls: z.array(z.string()).optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).default("members"),
  status: z.enum(["draft", "published"]).default("draft"),
  metadata: z.record(z.unknown()).optional(),
}).superRefine((data, ctx) => {
  if (data.type === "product") {
    const result = productMetadataSchema.safeParse(data.metadata);
    if (!result.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Product cards require metadata with price (integer cents), optional inventory, and optional stripePriceId",
        path: ["metadata"],
      });
    }
  }
});

const updateCardSchema = z.object({
  title: z.string().optional(),
  content: z.string().optional(),
  mediaUrls: z.array(z.string()).optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const createCommentSchema = z.object({
  content: z.string().min(1),
  parentCommentId: z.number().optional(),
});

router.get("/feed/topics", requireAuth, requireActiveSubscription, async (req, res) => {
  const allTopics = await db.select().from(topics).where(eq(topics.isActive, true)).orderBy(asc(topics.sortOrder), desc(topics.createdAt));
  const gateMap = await buildPlanGateMap();
  const isAdmin = req.user?.role === "admin";
  const userPlanIds = req.user ? await getUserActivePlanIds(req.user.userId) : new Set<number>();
  const hasComplimentary = req.user ? await getUserComplimentaryAccess(req.user.userId) : false;

  let userRoleIds: Set<number> = new Set();
  if (req.user) {
    const assignments = await db.select({ roleId: userRoleAssignments.roleId })
      .from(userRoleAssignments)
      .where(and(eq(userRoleAssignments.userId, req.user.userId), eq(userRoleAssignments.isActive, true)));
    userRoleIds = new Set(assignments.map(a => a.roleId));
  }

  const allRoleIds = new Set<number>();
  for (const t of allTopics) {
    if (t.postingRoleIds && t.postingRoleIds.length > 0) {
      for (const rid of t.postingRoleIds) allRoleIds.add(rid);
    }
  }
  const roleNameMap = new Map<number, string>();
  if (allRoleIds.size > 0) {
    const roles = await db.select({ id: memberRoles.id, name: memberRoles.name })
      .from(memberRoles)
      .where(inArray(memberRoles.id, [...allRoleIds]));
    for (const r of roles) roleNameMap.set(r.id, r.name);
  }

  const enriched = await Promise.all(allTopics.map(async (t) => {
    const requiredPlanIds = gateMap.topicToPlans.get(t.id);
    const hasAccess = hasAccessToGatedContent(requiredPlanIds, userPlanIds, isAdmin, hasComplimentary);
    const requiredPlanNames = requiredPlanIds && requiredPlanIds.length > 0
      ? await getPlanNamesForIds(requiredPlanIds)
      : [];

    const postingRoleIds = t.postingRoleIds || [];
    const postingRoleNames = postingRoleIds.map(id => roleNameMap.get(id)).filter(Boolean) as string[];
    const canPost = isAdmin || postingRoleIds.length === 0 || postingRoleIds.some(id => userRoleIds.has(id));

    return {
      ...t,
      createdAt: t.createdAt.toISOString(),
      isGated: !hasAccess,
      requiredPlanNames: hasAccess ? [] : requiredPlanNames,
      postingRoleIds,
      postingRoleNames,
      canPost,
    };
  }));

  return ok(res, enriched);
});

router.post("/feed/topics", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createTopicSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const id = generateId();
  const slug = slugify(parsed.data.name);

  const [{ maxOrder }] = await db
    .select({ maxOrder: sql<number>`COALESCE(MAX(${topics.sortOrder}), 0)` })
    .from(topics);

  const [topic] = await db.insert(topics).values({
    id,
    slug,
    createdBy: req.user!.userId,
    sortOrder: (maxOrder ?? 0) + 1,
    ...parsed.data,
  }).returning();

  return ok(res, { ...topic, createdAt: topic.createdAt.toISOString() }, 201);
});

router.post("/feed/topics/reorder", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = reorderTopicsSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { topicIds } = parsed.data;
  if (new Set(topicIds).size !== topicIds.length) {
    return error(res, "Duplicate topic IDs in reorder list", 400);
  }

  const activeTopics = await db.select({ id: topics.id }).from(topics).where(eq(topics.isActive, true));
  const activeIds = new Set(activeTopics.map(t => t.id));
  if (topicIds.length !== activeIds.size || !topicIds.every(id => activeIds.has(id))) {
    return error(res, "Reorder list must contain exactly all active topic IDs", 400);
  }

  await db.transaction(async (tx) => {
    for (let i = 0; i < topicIds.length; i++) {
      await tx.update(topics).set({ sortOrder: i + 1 }).where(eq(topics.id, topicIds[i]));
    }
  });

  return ok(res, { message: "Topics reordered" });
});

router.patch("/feed/topics/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateTopicSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [topic] = await db.update(topics)
    .set(parsed.data)
    .where(eq(topics.id, req.params.id))
    .returning();

  if (!topic) return error(res, "Topic not found", 404);
  return ok(res, { ...topic, createdAt: topic.createdAt.toISOString() });
});

router.delete("/feed/topics/:id", requireAuth, requireRole("admin"), async (req, res) => {
  await db.update(topics).set({ isActive: false }).where(eq(topics.id, req.params.id));
  return ok(res, { message: "Topic deleted" });
});

router.get("/feed", requireAuth, requireActiveSubscription, async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  let purchasedCardIds: Set<string> | undefined;
  if (req.user) {
    const purchases = await db.select({ cardId: productPurchases.cardId })
      .from(productPurchases)
      .where(and(
        eq(productPurchases.userId, req.user.userId),
        eq(productPurchases.status, "completed"),
      ));
    purchasedCardIds = new Set(purchases.map((p) => p.cardId));
  }

  const hasComplimentaryFeed = req.user ? await getUserComplimentaryAccess(req.user.userId) : false;
  const ctx = buildGateContext(req.user, purchasedCardIds, hasComplimentaryFeed);

  const gateMap = await buildPlanGateMap();
  const isAdmin = req.user?.role === "admin";
  const userPlanIds = req.user ? await getUserActivePlanIds(req.user.userId) : new Set<number>();

  const conditions: ReturnType<typeof eq>[] = [];

  if (req.query.topicId) conditions.push(eq(cards.topicId, String(req.query.topicId)));
  if (req.query.type) conditions.push(eq(cards.type, String(req.query.type)));

  if (req.query.status) {
    conditions.push(eq(cards.status, String(req.query.status)));
  } else if (ctx.role !== "admin") {
    conditions.push(eq(cards.status, "published"));
  } else {
    conditions.push(ne(cards.status, "deleted"));
  }

  if (req.query.authorId) conditions.push(eq(cards.authorId, Number(req.query.authorId)));
  if (cursor) conditions.push(lt(cards.createdAt, new Date(cursor)));

  // Task #273: live-stream feed cards are now ephemeral announcements.
  // They are visible only while `metadata.isLive === 'true'`; once the
  // host ends the stream (or the reaper closes a stale session) we set
  // `metadata.isLive = false` and the card disappears from the feed.
  // This filter also retroactively hides legacy "Stream ended" tiles
  // already in production — no manual data cleanup needed.
  conditions.push(sql`(
    ${cards.type} <> 'live_stream'
    OR (${cards.metadata}->>'isLive') = 'true'
  )`);

  // Task #273: only show NEW-style recording teaser cards (those with
  // `metadata.isTeaser = true`). Legacy recording cards posted before
  // this change embedded a black-box <video> player — hide them from
  // the feed entirely. They remain accessible via Past Streams which
  // queries `streamSessions` directly, so no recordings are lost.
  conditions.push(sql`(
    ${cards.type} <> 'recording'
    OR (${cards.metadata}->>'isTeaser') = 'true'
  )`);

  // Apple App Review 1.2: filter blocked authors and per-viewer hidden cards
  const viewerId = req.user?.userId;
  const blockedIds = await getBlockedUserIdsBi(viewerId);
  const hiddenCardIds = await getHiddenTargets(viewerId, "card");
  const removedAuthorIds = await getRemovedUserIds();
  const excludedAuthorIds = new Set([...blockedIds, ...removedAuthorIds]);
  if (excludedAuthorIds.size > 0) {
    conditions.push(sql`${cards.authorId} NOT IN (${sql.join([...excludedAuthorIds].map((i) => sql`${i}`), sql`, `)})`);
  }
  if (hiddenCardIds.size > 0) {
    conditions.push(sql`${cards.id} NOT IN (${sql.join([...hiddenCardIds].map((i) => sql`${i}`), sql`, `)})`);
  }

  const rows = await db
    .select({
      card: cards,
      authorEmail: users.email,
      authorUsername: users.username,
      authorFirstName: users.firstName,
      authorLastName: users.lastName,
      authorAvatarUrl: userProfiles.avatarUrl,
      topicName: topics.name,
    })
    .from(cards)
    .leftJoin(users, eq(cards.authorId, users.id))
    .leftJoin(userProfiles, eq(cards.authorId, userProfiles.userId))
    .leftJoin(topics, eq(cards.topicId, topics.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(cards.createdAt))
    .limit(limit + 1);

  let likedCardIds: Set<string> = new Set();
  let votedOptions: Map<string, number> = new Map();
  if (req.user) {
    const cardIds = rows.map((r) => r.card.id);
    if (cardIds.length > 0) {
      const likes = await db.select({ cardId: cardInteractions.cardId })
        .from(cardInteractions)
        .where(
          and(
            eq(cardInteractions.userId, req.user.userId),
            eq(cardInteractions.type, "like"),
            inArray(cardInteractions.cardId, cardIds)
          )
        );
      likedCardIds = new Set(likes.map((l) => l.cardId));

      const votes = await db.select({ cardId: cardInteractions.cardId, metadata: cardInteractions.metadata })
        .from(cardInteractions)
        .where(
          and(
            eq(cardInteractions.userId, req.user.userId),
            eq(cardInteractions.type, "vote"),
            inArray(cardInteractions.cardId, cardIds)
          )
        );
      for (const v of votes) {
        const meta = v.metadata as { optionIndex?: number } | null;
        if (meta && typeof meta.optionIndex === "number") {
          votedOptions.set(v.cardId, meta.optionIndex);
        }
      }
    }
  }

  // Batch-fetch author roles for all unique authors in the feed
  const authorIds = [...new Set(rows.map((r) => r.card.authorId))];
  const authorRolesMap = new Map<number, Array<Record<string, unknown>>>();
  if (authorIds.length > 0) {
    const roleRows = await db.select({ userId: userRoleAssignments.userId, role: memberRoles })
      .from(userRoleAssignments)
      .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
      .where(and(inArray(userRoleAssignments.userId, authorIds), eq(userRoleAssignments.isActive, true)));

    for (const row of roleRows) {
      if (!row.role) continue;
      const existing = authorRolesMap.get(row.userId) || [];
      existing.push({ ...row.role, createdAt: row.role.createdAt.toISOString() });
      authorRolesMap.set(row.userId, existing);
    }
  }

  const enriched = await Promise.all(rows.map(async (r) => {
    let access = checkCardAccess(r.card, ctx);

    if (access.allowed) {
      const topicPlanIds = gateMap.topicToPlans.get(r.card.topicId);
      if (topicPlanIds && topicPlanIds.length > 0 && !hasAccessToGatedContent(topicPlanIds, userPlanIds, isAdmin, hasComplimentaryFeed)) {
        access = { allowed: false, reason: "Upgrade your plan to access this content" };
      }
    }

    const [signedAvatarUrl, signedMediaUrls] = await Promise.all([
      resolveMediaUrl(r.authorAvatarUrl),
      access.allowed ? resolveMediaUrls(r.card.mediaUrls as string[] | null) : null,
    ]);
    const base = {
      ...r.card,
      mediaUrls: signedMediaUrls ?? r.card.mediaUrls,
      createdAt: r.card.createdAt.toISOString(),
      updatedAt: r.card.updatedAt?.toISOString() || null,
      author: {
        id: r.card.authorId,
        email: r.authorEmail,
        username: r.authorUsername,
        firstName: r.authorFirstName,
        lastName: r.authorLastName,
        avatarUrl: signedAvatarUrl,
        role: "member",
        isActive: true,
        createdAt: r.card.createdAt.toISOString(),
        roles: authorRolesMap.get(r.card.authorId) || [],
      },
      topicName: r.topicName,
      isLiked: likedCardIds.has(r.card.id),
      userVotedOption: votedOptions.has(r.card.id) ? votedOptions.get(r.card.id) : null,
      isGated: !access.allowed,
      gateReason: access.reason || null,
    };

    if (!access.allowed) {
      if (r.card.type === "product") {
        return {
          ...base,
          content: null,
          mediaUrls: null,
        };
      }
      return {
        ...base,
        content: null,
        mediaUrls: null,
        metadata: null,
      };
    }

    return base;
  }));

  const result = buildPaginatedResponse(enriched, limit, (item) => item.createdAt);
  return res.json(result);
});

router.post("/feed/cards", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = createCardSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  if (parsed.data.type === "product" && req.user!.role !== "admin") {
    return error(res, "Only admins can create product cards", 403);
  }

  if (parsed.data.type === "poll" && req.user!.role !== "admin") {
    const [settings] = await db.select().from(appSettings).limit(1);
    const sections = (settings?.enabledSections ?? {}) as Record<string, unknown>;
    if (sections.memberPolls === false) {
      return error(res, "Poll creation is disabled by the administrator", 403);
    }
  }

  const [topic] = await db.select().from(topics).where(eq(topics.id, parsed.data.topicId)).limit(1);
  if (!topic) return error(res, "Topic not found", 404);

  if (topic.postingRoleIds && topic.postingRoleIds.length > 0 && req.user!.role !== "admin") {
    const assignments = await db.select({ roleId: userRoleAssignments.roleId })
      .from(userRoleAssignments)
      .where(and(eq(userRoleAssignments.userId, req.user!.userId), eq(userRoleAssignments.isActive, true)));
    const userRoleIds = new Set(assignments.map(a => a.roleId));
    const hasPermission = topic.postingRoleIds.some(id => userRoleIds.has(id));
    if (!hasPermission) {
      const roleNames = await db.select({ name: memberRoles.name })
        .from(memberRoles)
        .where(inArray(memberRoles.id, topic.postingRoleIds));
      const names = roleNames.map(r => r.name).join(", ");
      return error(res, names ? `Only ${names} can post in this topic` : "Only authorized roles can post in this topic", 403);
    }
  }

  // Write-time ownership check: prevent attaching another user's private media.
  if (parsed.data.mediaUrls && parsed.data.mediaUrls.length > 0) {
    const ownershipErr = await rejectUnownedPrivateMediaUrls(parsed.data.mediaUrls, req.user!.userId, req.user!.role);
    if (ownershipErr) return error(res, ownershipErr, 403);
  }

  // Apple App Review 1.2: pre-publication content filter
  const candidateText = `${parsed.data.title || ""} ${parsed.data.content || ""}`;
  const blockedWord = findBlockedTerm(candidateText);
  if (blockedWord) {
    return respondContentBlocked(res, blockedWord);
  }

  const id = generateId();
  const [card] = await db.insert(cards).values({
    id,
    authorId: req.user!.userId,
    ...parsed.data,
  }).returning();

  return ok(res, { ...card, createdAt: card.createdAt.toISOString(), updatedAt: null }, 201);
});

router.get("/feed/cards/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const [row] = await db
    .select({
      card: cards,
      authorEmail: users.email,
      authorUsername: users.username,
      authorFirstName: users.firstName,
      authorLastName: users.lastName,
      topic: topics,
    })
    .from(cards)
    .leftJoin(users, eq(cards.authorId, users.id))
    .leftJoin(topics, eq(cards.topicId, topics.id))
    .where(eq(cards.id, req.params.id))
    .limit(1);

  if (!row) return error(res, "Card not found", 404);

  // Apple App Review 1.2 / 5.1.1(v): refuse direct access if the viewer has
  // blocked the author (or been blocked by them), if the viewer hid this card,
  // or if the author is removed (banned, deleted, or pending hard-delete).
  if (req.user) {
    const [blockedAuthors, hiddenCards, removedAuthors] = await Promise.all([
      getBlockedUserIdsBi(req.user.userId),
      getHiddenTargets(req.user.userId, "card"),
      getRemovedUserIds(),
    ]);
    if (
      (row.card.authorId !== null && blockedAuthors.has(row.card.authorId)) ||
      hiddenCards.has(row.card.id) ||
      (row.card.authorId !== null && removedAuthors.has(row.card.authorId))
    ) {
      return error(res, "Card not found", 404);
    }
  }

  let singlePurchasedIds: Set<string> | undefined;
  if (req.user) {
    const purchases = await db.select({ cardId: productPurchases.cardId })
      .from(productPurchases)
      .where(and(
        eq(productPurchases.userId, req.user.userId),
        eq(productPurchases.cardId, req.params.id),
        eq(productPurchases.status, "completed"),
      ));
    singlePurchasedIds = new Set(purchases.map((p) => p.cardId));
  }
  const hasComplimentarySingle = req.user ? await getUserComplimentaryAccess(req.user.userId) : false;
  const ctx = buildGateContext(req.user, singlePurchasedIds, hasComplimentarySingle);
  const access = checkCardAccess(row.card, ctx);

  let isLiked = false;
  if (req.user) {
    const [like] = await db.select().from(cardInteractions)
      .where(and(
        eq(cardInteractions.cardId, row.card.id),
        eq(cardInteractions.userId, req.user.userId),
        eq(cardInteractions.type, "like")
      )).limit(1);
    isLiked = !!like;
  }

  const signedMediaUrls = access.allowed
    ? await resolveMediaUrls(row.card.mediaUrls as string[] | null)
    : null;

  const result = {
    ...row.card,
    mediaUrls: signedMediaUrls ?? row.card.mediaUrls,
    createdAt: row.card.createdAt.toISOString(),
    updatedAt: row.card.updatedAt?.toISOString() || null,
    author: {
      id: row.card.authorId,
      email: row.authorEmail,
      username: row.authorUsername,
      firstName: row.authorFirstName,
      lastName: row.authorLastName,
      role: "member",
      isActive: true,
      createdAt: row.card.createdAt.toISOString(),
    },
    topic: row.topic ? { ...row.topic, createdAt: row.topic.createdAt.toISOString() } : null,
    isLiked,
    isGated: !access.allowed,
    gateReason: access.reason || null,
  };

  if (!access.allowed) {
    if (row.card.type === "product") {
      return ok(res, { ...result, content: null, mediaUrls: null });
    }
    return ok(res, { ...result, content: null, mediaUrls: null, metadata: null });
  }

  return ok(res, result);
});

router.patch("/feed/cards/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = updateCardSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db.select().from(cards).where(eq(cards.id, req.params.id)).limit(1);
  if (!existing) return error(res, "Card not found", 404);
  if (existing.authorId !== req.user!.userId && req.user!.role !== "admin") {
    return error(res, "Not authorized", 403);
  }

  // Only admins can update product cards; validate product metadata if provided
  if (existing.type === "product" && req.user!.role !== "admin") {
    return error(res, "Only admins can update product cards", 403);
  }
  if (existing.type === "product" && parsed.data.metadata) {
    const result = productMetadataSchema.safeParse(parsed.data.metadata);
    if (!result.success) {
      return error(res, "Invalid product metadata", 400);
    }
  }

  // Write-time ownership check on edit: only validate media paths that are
  // genuinely NEW (not already stored on this card). Retaining existing card
  // media during an edit is always allowed without an ownership record — the
  // author already attached those objects via a prior authenticated upload.
  if (parsed.data.mediaUrls && parsed.data.mediaUrls.length > 0) {
    const storedUrls = new Set(existing.mediaUrls ?? []);
    const newUrls = parsed.data.mediaUrls.filter((u) => !storedUrls.has(u));
    if (newUrls.length > 0) {
      const ownershipErr = await rejectUnownedPrivateMediaUrls(newUrls, req.user!.userId, req.user!.role);
      if (ownershipErr) return error(res, ownershipErr, 403);
    }
  }

  // Re-run pre-publication content filter on edits so creators can't bypass
  // the gate by saving clean content and editing in disallowed terms.
  for (const field of ["title", "content"] as const) {
    const v = parsed.data[field];
    if (typeof v === "string") {
      const hit = findBlockedTerm(v);
      if (hit) return respondContentBlocked(res, hit);
    }
  }

  const [card] = await db.update(cards)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(cards.id, req.params.id))
    .returning();

  return ok(res, { ...card, createdAt: card.createdAt.toISOString(), updatedAt: card.updatedAt?.toISOString() || null });
});

router.delete("/feed/cards/:id", requireAuth, requireActiveSubscription, async (req, res) => {
  const [existing] = await db.select().from(cards).where(eq(cards.id, req.params.id)).limit(1);
  if (!existing) return error(res, "Card not found", 404);
  if (existing.authorId !== req.user!.userId && req.user!.role !== "admin") {
    return error(res, "Not authorized", 403);
  }

  await db.update(cards).set({ status: "deleted", updatedAt: new Date() }).where(eq(cards.id, req.params.id));
  return ok(res, { message: "Card deleted" });
});

router.patch("/feed/cards/:id/status", requireAuth, requireActiveSubscription, async (req, res) => {
  const { status } = req.body;
  if (!status) return error(res, "Status required", 400);

  const [existing] = await db.select().from(cards).where(eq(cards.id, req.params.id)).limit(1);
  if (!existing) return error(res, "Card not found", 404);
  if (existing.authorId !== req.user!.userId && req.user!.role !== "admin") {
    return error(res, "Not authorized", 403);
  }

  try {
    assertValidTransition(existing.status, status);
  } catch (e: unknown) {
    return error(res, (e as Error).message, 400);
  }

  const [card] = await db.update(cards)
    .set({ status, updatedAt: new Date() })
    .where(eq(cards.id, req.params.id))
    .returning();

  return ok(res, { ...card, createdAt: card.createdAt.toISOString(), updatedAt: card.updatedAt?.toISOString() || null });
});

router.post("/feed/cards/:id/like", requireAuth, requireActiveSubscription, async (req, res) => {
  const cardId = req.params.id;
  const userId = req.user!.userId;

  const [existing] = await db.select().from(cardInteractions)
    .where(and(
      eq(cardInteractions.cardId, cardId),
      eq(cardInteractions.userId, userId),
      eq(cardInteractions.type, "like")
    )).limit(1);

  if (existing) {
    await db.delete(cardInteractions).where(eq(cardInteractions.id, existing.id));
    await db.update(cards).set({ likeCount: sql`${cards.likeCount} - 1` }).where(eq(cards.id, cardId));
    const [card] = await db.select({ likeCount: cards.likeCount }).from(cards).where(eq(cards.id, cardId)).limit(1);
    return ok(res, { liked: false, likeCount: card?.likeCount || 0 });
  } else {
    await db.insert(cardInteractions).values({ cardId, userId, type: "like" });
    await db.update(cards).set({ likeCount: sql`${cards.likeCount} + 1` }).where(eq(cards.id, cardId));
    const [card] = await db.select({ likeCount: cards.likeCount, authorId: cards.authorId, title: cards.title }).from(cards).where(eq(cards.id, cardId)).limit(1);

    if (card && card.authorId !== userId) {
      const [liker] = await db.select({ username: users.username, firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, userId)).limit(1);
      const likerName = liker?.firstName ? `${liker.firstName} ${liker.lastName || ""}`.trim() : liker?.username || "Someone";
      const truncatedTitle = card.title && card.title.length > 50 ? card.title.slice(0, 50) + "…" : card.title || "your post";
      createNotification({
        userId: card.authorId,
        type: "like",
        title: `${likerName} liked your post`,
        body: truncatedTitle,
        relatedId: cardId,
        relatedType: "card",
        actorId: userId,
      }).catch(() => {});
    }

    return ok(res, { liked: true, likeCount: card?.likeCount || 0 });
  }
});

router.post("/feed/cards/:id/vote", requireAuth, requireActiveSubscription, async (req, res) => {
  const cardId = req.params.id;
  const userId = req.user!.userId;
  const { optionIndex } = req.body;

  if (typeof optionIndex !== "number" || optionIndex < 0) {
    return error(res, "Valid optionIndex is required", 400);
  }

  const [card] = await db.select().from(cards).where(eq(cards.id, cardId)).limit(1);
  if (!card) return error(res, "Card not found", 404);
  if (card.type !== "poll") return error(res, "Card is not a poll", 400);

  let purchasedCardIds: Set<string> | undefined;
  if (req.user) {
    const purchases = await db.select({ cardId: productPurchases.cardId })
      .from(productPurchases)
      .where(and(eq(productPurchases.userId, req.user.userId), eq(productPurchases.status, "completed")));
    purchasedCardIds = new Set(purchases.map((p) => p.cardId));
  }
  const hasComplimentaryPoll = req.user ? await getUserComplimentaryAccess(req.user.userId) : false;
  const ctx = buildGateContext(req.user, purchasedCardIds, hasComplimentaryPoll);
  const access = checkCardAccess(card, ctx);
  if (!access.allowed) {
    return error(res, "You do not have access to this content", 403);
  }

  const meta = card.metadata as { options?: Array<{ label: string; votes: number }> } | null;
  if (!meta?.options || optionIndex >= meta.options.length) {
    return error(res, "Invalid option index", 400);
  }

  try {
    await db.insert(cardInteractions).values({
      cardId,
      userId,
      type: "vote",
      metadata: { optionIndex },
    });
  } catch (err: any) {
    if (err.code === "23505") {
      return error(res, "You have already voted on this poll", 400);
    }
    throw err;
  }

  const allVotes = await db.select({ metadata: cardInteractions.metadata })
    .from(cardInteractions)
    .where(and(eq(cardInteractions.cardId, cardId), eq(cardInteractions.type, "vote")));

  const voteCounts = new Map<number, number>();
  for (const v of allVotes) {
    const m = v.metadata as { optionIndex?: number } | null;
    if (m && typeof m.optionIndex === "number") {
      voteCounts.set(m.optionIndex, (voteCounts.get(m.optionIndex) || 0) + 1);
    }
  }

  const updatedOptions = meta.options.map((opt, i) => ({
    ...opt,
    votes: voteCounts.get(i) || 0,
  }));

  const [updated] = await db.update(cards)
    .set({ metadata: { ...meta, options: updatedOptions }, updatedAt: new Date() })
    .where(eq(cards.id, cardId))
    .returning();

  return ok(res, {
    voted: true,
    optionIndex,
    metadata: updated.metadata,
  });
});

router.get("/feed/cards/:id/comments", requireAuth, requireActiveSubscription, async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions = [eq(cardComments.cardId, req.params.id)];
  if (cursor) conditions.push(lt(cardComments.createdAt, new Date(cursor)));

  const viewerIdC = req.user?.userId;
  const blockedAuthors = await getBlockedUserIdsBi(viewerIdC);
  const removedAuthors = await getRemovedUserIds();
  const excludedAuthors = new Set([...blockedAuthors, ...removedAuthors]);
  if (excludedAuthors.size > 0) {
    conditions.push(sql`${cardComments.authorId} NOT IN (${sql.join([...excludedAuthors].map((i) => sql`${i}`), sql`, `)})`);
  }
  const hiddenComments = await getHiddenTargets(viewerIdC, "comment");
  if (hiddenComments.size > 0) {
    const cIds = [...hiddenComments].map((i) => parseInt(i, 10)).filter((n) => !isNaN(n));
    if (cIds.length > 0) {
      conditions.push(sql`${cardComments.id} NOT IN (${sql.join(cIds.map((i) => sql`${i}`), sql`, `)})`);
    }
  }

  const rows = await db
    .select({
      comment: cardComments,
      authorEmail: users.email,
      authorUsername: users.username,
      authorFirstName: users.firstName,
      authorLastName: users.lastName,
    })
    .from(cardComments)
    .leftJoin(users, eq(cardComments.authorId, users.id))
    .where(and(...conditions))
    .orderBy(desc(cardComments.createdAt))
    .limit(limit + 1);

  const enriched = rows.map((r) => {
    const isDeleted = !!r.comment.deletedAt;
    return {
      ...r.comment,
      // Surface a stable placeholder for soft-deleted rows so reply
      // threads keep their visual anchor without leaking the original
      // body to anyone (including the original author).
      content: isDeleted ? COMMENT_DELETED_PLACEHOLDER : r.comment.content,
      createdAt: r.comment.createdAt.toISOString(),
      updatedAt: r.comment.updatedAt ? r.comment.updatedAt.toISOString() : null,
      isDeleted,
      author: {
        id: r.comment.authorId,
        email: r.authorEmail,
        username: r.authorUsername,
        firstName: r.authorFirstName,
        lastName: r.authorLastName,
        role: "member",
        isActive: true,
        createdAt: r.comment.createdAt.toISOString(),
      },
    };
  });

  const result = buildPaginatedResponse(enriched, limit, (item) => item.createdAt);
  return res.json(result);
});

router.post("/feed/cards/:id/comments", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = createCommentSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const blockedCommentTerm = findBlockedTerm(parsed.data.content);
  if (blockedCommentTerm) {
    return respondContentBlocked(res, blockedCommentTerm);
  }

  // Apple App Review 1.2: cannot comment on a blocked author’s post
  const [parentCard] = await db.select({ authorId: cards.authorId }).from(cards).where(eq(cards.id, req.params.id)).limit(1);
  if (!parentCard) return error(res, "Card not found", 404);
  const blockedSet = await getBlockedUserIdsBi(req.user!.userId);
  if (blockedSet.has(parentCard.authorId)) {
    return error(res, "You cannot comment on this post.", 403);
  }

  const [comment] = await db.insert(cardComments).values({
    cardId: req.params.id,
    authorId: req.user!.userId,
    content: parsed.data.content,
    parentCommentId: parsed.data.parentCommentId || null,
  }).returning();

  await db.update(cards).set({ commentCount: sql`${cards.commentCount} + 1` }).where(eq(cards.id, req.params.id));

  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  const commenterName = user?.firstName ? `${user.firstName} ${user.lastName || ""}`.trim() : user?.username || "Someone";

  const [card] = await db.select({ authorId: cards.authorId, title: cards.title }).from(cards).where(eq(cards.id, req.params.id)).limit(1);
  const truncatedTitle = card?.title && card.title.length > 50 ? card.title.slice(0, 50) + "…" : card?.title || "a post";

  const notifiedUserIds = new Set<number>();

  if (parsed.data.parentCommentId) {
    const [parentComment] = await db.select({ authorId: cardComments.authorId }).from(cardComments).where(eq(cardComments.id, parsed.data.parentCommentId)).limit(1);
    if (parentComment && parentComment.authorId !== req.user!.userId) {
      notifiedUserIds.add(parentComment.authorId);
      createNotification({
        userId: parentComment.authorId,
        type: "reply",
        title: `${commenterName} replied to your comment`,
        body: parsed.data.content.slice(0, 100),
        relatedId: req.params.id,
        relatedType: "card",
        actorId: req.user!.userId,
      }).catch(() => {});
    }
  }

  if (card && card.authorId !== req.user!.userId && !notifiedUserIds.has(card.authorId)) {
    createNotification({
      userId: card.authorId,
      type: "comment",
      title: `${commenterName} commented on your post`,
      body: truncatedTitle,
      relatedId: req.params.id,
      relatedType: "card",
      actorId: req.user!.userId,
    }).catch(() => {});
    notifiedUserIds.add(card.authorId);
  }

  const mentionMatches = parsed.data.content.match(/@(\w+)/g);
  if (mentionMatches) {
    const usernames = [...new Set(mentionMatches.map((m) => m.slice(1)))];
    const mentionedUsers = await db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(inArray(users.username, usernames));

    for (const mentioned of mentionedUsers) {
      if (mentioned.id === req.user!.userId) continue;
      if (blockedSet.has(mentioned.id)) continue;
      createNotification({
        userId: mentioned.id,
        type: "mention",
        title: "You were mentioned in a comment",
        body: `@${user.username} mentioned you: "${parsed.data.content.slice(0, 100)}"`,
        relatedId: req.params.id,
        relatedType: "card",
        actorId: req.user!.userId,
      }).catch(() => {});
    }
  }

  return ok(res, {
    ...comment,
    createdAt: comment.createdAt.toISOString(),
    author: {
      id: user.id,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt.toISOString(),
    },
  }, 201);
});

// 15-minute edit window for comments. Mirrors the chat message window
// so the surface feels consistent across post composer, message composer,
// and comment composer.
const COMMENT_EDIT_WINDOW_MS = 15 * 60 * 1000;
const COMMENT_DELETED_PLACEHOLDER = "[Comment deleted]";

const updateCommentSchema = z.object({
  content: z.string().min(1).max(2000),
});

// PATCH /feed/cards/:id/comments/:commentId — author-only edit within 15 min
router.patch("/feed/cards/:id/comments/:commentId", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = updateCommentSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const commentId = parseInt(req.params.commentId, 10);
  if (!Number.isFinite(commentId)) return error(res, "Invalid comment id", 400);

  const [existing] = await db
    .select()
    .from(cardComments)
    .where(eq(cardComments.id, commentId))
    .limit(1);
  if (!existing || existing.cardId !== req.params.id) {
    return error(res, "Comment not found", 404);
  }
  if (existing.deletedAt) return error(res, "Comment was deleted", 410);
  if (existing.authorId !== req.user!.userId) {
    return error(res, "Not your comment", 403);
  }
  if (Date.now() - new Date(existing.createdAt).getTime() > COMMENT_EDIT_WINDOW_MS) {
    return error(res, "Edit window has passed", 400);
  }

  // Re-run the word filter on the new text — the gate cannot be bypassed
  // by posting clean content and editing in disallowed terms later.
  const blocked = findBlockedTerm(parsed.data.content);
  if (blocked) return respondContentBlocked(res, blocked);

  const updatedAt = new Date();
  await db
    .update(cardComments)
    .set({ content: parsed.data.content, updatedAt })
    .where(eq(cardComments.id, commentId));

  const [author] = await db.select().from(users).where(eq(users.id, existing.authorId)).limit(1);
  return ok(res, {
    id: existing.id,
    cardId: existing.cardId,
    authorId: existing.authorId,
    content: parsed.data.content,
    parentCommentId: existing.parentCommentId,
    createdAt: existing.createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    isDeleted: false,
    author: author ? {
      id: author.id,
      email: author.email,
      username: author.username,
      firstName: author.firstName,
      lastName: author.lastName,
      role: author.role,
      isActive: author.isActive,
      createdAt: author.createdAt.toISOString(),
    } : undefined,
  });
});

// DELETE /feed/cards/:id/comments/:commentId — soft delete (author or admin)
router.delete("/feed/cards/:id/comments/:commentId", requireAuth, requireActiveSubscription, async (req, res) => {
  const commentId = parseInt(req.params.commentId, 10);
  if (!Number.isFinite(commentId)) return error(res, "Invalid comment id", 400);

  const [existing] = await db
    .select()
    .from(cardComments)
    .where(eq(cardComments.id, commentId))
    .limit(1);
  if (!existing || existing.cardId !== req.params.id) {
    return error(res, "Comment not found", 404);
  }
  if (existing.deletedAt) return error(res, "Comment already deleted", 410);

  const actorId = req.user!.userId;
  const isAuthor = existing.authorId === actorId;
  const isAdmin = req.user!.role === "admin";
  if (!isAuthor && !isAdmin) {
    return error(res, "Not allowed", 403);
  }

  // Soft-delete + decrement parent count atomically. We never drop the
  // row so reply threading stays intact and any referencing replies keep
  // their visual anchor.
  //
  // The pre-read above is for authz only — the actual delete is gated by
  // `WHERE deleted_at IS NULL` so two concurrent DELETEs cannot both
  // soft-delete the same row and double-decrement the comment count.
  // Only the request whose UPDATE flipped the row decrements; the loser
  // gets a 410 like a normal already-deleted response.
  const deletedAt = new Date();
  const flipped = await db.transaction(async (tx) => {
    const updated = await tx
      .update(cardComments)
      .set({ deletedAt, deletedBy: actorId })
      .where(and(eq(cardComments.id, commentId), isNull(cardComments.deletedAt)))
      .returning({ id: cardComments.id });
    if (updated.length === 0) return false;
    await tx
      .update(cards)
      .set({ commentCount: sql`GREATEST(${cards.commentCount} - 1, 0)` })
      .where(eq(cards.id, existing.cardId));
    return true;
  });
  if (!flipped) return error(res, "Comment already deleted", 410);

  return ok(res, {
    commentId,
    deletedAt: deletedAt.toISOString(),
  });
});

router.get("/feed/stats", requireAuth, requireActiveSubscription, async (req, res) => {
  const [totalCards] = await db.select({ count: count() }).from(cards).where(eq(cards.status, "published"));
  const [totalDrafts] = await db.select({ count: count() }).from(cards).where(eq(cards.status, "draft"));
  const [totalComments] = await db.select({ count: count() }).from(cardComments);
  const totalLikesResult = await db.select({ total: sql<number>`COALESCE(SUM(${cards.likeCount}), 0)` }).from(cards);

  const topicBreakdown = await db
    .select({
      topicId: cards.topicId,
      topicName: topics.name,
      cardCount: count(),
    })
    .from(cards)
    .leftJoin(topics, eq(cards.topicId, topics.id))
    .where(eq(cards.status, "published"))
    .groupBy(cards.topicId, topics.name);

  const typeBreakdown = await db
    .select({
      type: cards.type,
      count: count(),
    })
    .from(cards)
    .where(eq(cards.status, "published"))
    .groupBy(cards.type);

  return ok(res, {
    totalCards: totalCards.count,
    totalPublished: totalCards.count,
    totalDrafts: totalDrafts.count,
    totalComments: totalComments.count,
    totalLikes: Number(totalLikesResult[0]?.total || 0),
    topicBreakdown: topicBreakdown.map((t) => ({
      topicId: t.topicId,
      topicName: t.topicName || "Unknown",
      cardCount: t.cardCount,
    })),
    typeBreakdown: typeBreakdown.map((t) => ({
      type: t.type,
      count: t.count,
    })),
  });
});

export default router;
