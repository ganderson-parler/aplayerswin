import { Router, type IRouter } from "express";
import { eq, desc, and, ne, not, sql, count, inArray, gte, lt, ilike } from "drizzle-orm";
import { db } from "@workspace/db";
import { userNotifications, users, userProfiles, userRoleAssignments, memberRoles, userSubscriptions, subscriptionPlans, conversations, conversationParticipants, messages, cards, cardComments, devicePushTokens } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { requireActiveSubscription } from "../shared/subscription-gate";
import { ok, error, generateId } from "../shared/utils";
import { z } from "zod";
import { broadcastToUser, broadcastToConversation } from "../ws";
import { sendPushToUser } from "../shared/push";
import { createNotification } from "../shared/notifications";

const router: IRouter = Router();

const DEFAULT_PREFERENCES = {
  like: true,
  comment: true,
  reply: true,
  mention: true,
  message: true,
  course_enrolled: true,
  quiz_result: true,
  certificate: true,
  referral: true,
  system: true,
  live_stream: true,
};

const preferencesSchema = z.object({
  like: z.boolean().optional(),
  comment: z.boolean().optional(),
  reply: z.boolean().optional(),
  mention: z.boolean().optional(),
  message: z.boolean().optional(),
  course_enrolled: z.boolean().optional(),
  quiz_result: z.boolean().optional(),
  certificate: z.boolean().optional(),
  referral: z.boolean().optional(),
  system: z.boolean().optional(),
  live_stream: z.boolean().optional(),
});

const systemNotificationSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().max(1000).optional(),
});

const broadcastSchema = z.object({
  deliveryMode: z.enum(["notification", "dm"]),
  title: z.string().min(1).max(200),
  body: z.string().max(2000).optional(),
  audience: z.object({
    type: z.enum(["everyone", "filtered"]),
    filters: z.object({
      planIds: z.array(z.number().int().positive()).optional(),
      roleIds: z.array(z.number().int().positive()).optional(),
      location: z.string().max(200).optional(),
      activityDays: z.number().int().min(1).max(3650).optional(),
      inactiveDays: z.number().int().min(1).max(3650).optional(),
      joinedWithinDays: z.number().int().min(1).max(3650).optional(),
    }).optional(),
  }),
});

/**
 * Resolves audience filters into a list of recipient user IDs.
 * Uses set intersection: each active filter narrows the audience further.
 * e.g. planIds=["Pro"] + location="Texas" → only Pro members in Texas.
 * Activity is measured by recent card posts or comments (no lastLoginAt field).
 */
async function getFilteredUserIds(adminId: number, audience: z.infer<typeof broadcastSchema>["audience"]): Promise<number[]> {
  // null = no filter applied yet; Set = accumulated intersection
  let userIds: Set<number> | null = null;

  // Each filter call intersects its result with the current set.
  // First call seeds the set; subsequent calls narrow it.
  const applyFilter = (ids: number[]) => {
    if (userIds === null) {
      userIds = new Set(ids);
    } else {
      const intersection = new Set<number>();
      for (const id of ids) {
        if (userIds.has(id)) intersection.add(id);
      }
      userIds = intersection;
    }
  };

  // "everyone" bypasses all filters — return all active non-admin users
  if (audience.type === "everyone" || !audience.filters) {
    const allUsers = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.isActive, true), ne(users.id, adminId)));
    return allUsers.map(u => u.id);
  }

  const filters = audience.filters;

  // Start with all active members as the base set
  const baseUsers = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.isActive, true), ne(users.id, adminId)));
  applyFilter(baseUsers.map(u => u.id));

  // Filter by subscription plan — users with active subscriptions on selected plans
  if (filters.planIds && filters.planIds.length > 0) {
    const subs = await db.select({ userId: userSubscriptions.userId })
      .from(userSubscriptions)
      .where(and(
        inArray(userSubscriptions.planId, filters.planIds),
        eq(userSubscriptions.status, "active")
      ));
    applyFilter(subs.map(s => s.userId));
  }

  // Filter by community role — users with active assignments to selected roles
  if (filters.roleIds && filters.roleIds.length > 0) {
    const assignments = await db.select({ userId: userRoleAssignments.userId })
      .from(userRoleAssignments)
      .where(and(
        inArray(userRoleAssignments.roleId, filters.roleIds),
        eq(userRoleAssignments.isActive, true)
      ));
    applyFilter(assignments.map(a => a.userId));
  }

  // Filter by location — case-insensitive partial match on profile location text
  if (filters.location && filters.location.trim()) {
    const profiles = await db.select({ userId: userProfiles.userId })
      .from(userProfiles)
      .where(ilike(userProfiles.location, `%${filters.location.trim()}%`));
    applyFilter(profiles.map(p => p.userId));
  }

  // Filter by recent activity — users who posted or commented within N days.
  // Uses cards + card_comments tables since there is no lastLoginAt field.
  if (filters.activityDays && filters.activityDays > 0) {
    const since = new Date();
    since.setDate(since.getDate() - filters.activityDays);
    const activePosters = await db.selectDistinct({ authorId: cards.authorId })
      .from(cards)
      .where(gte(cards.createdAt, since));
    const activeCommenters = await db.selectDistinct({ authorId: cardComments.authorId })
      .from(cardComments)
      .where(gte(cardComments.createdAt, since));
    const activeSet = new Set([
      ...activePosters.map(p => p.authorId),
      ...activeCommenters.map(c => c.authorId),
    ]);
    applyFilter(Array.from(activeSet).filter((id): id is number => id !== null));
  }

  // Filter by inactivity — users who have NOT posted or commented within N days.
  // Inverse of activityDays: find recently active users, then exclude them.
  if (filters.inactiveDays && filters.inactiveDays > 0) {
    const since = new Date();
    since.setDate(since.getDate() - filters.inactiveDays);
    const activePosters = await db.selectDistinct({ authorId: cards.authorId })
      .from(cards)
      .where(gte(cards.createdAt, since));
    const activeCommenters = await db.selectDistinct({ authorId: cardComments.authorId })
      .from(cardComments)
      .where(gte(cardComments.createdAt, since));
    const recentlyActiveIds = new Set([
      ...activePosters.map(p => p.authorId),
      ...activeCommenters.map(c => c.authorId),
    ]);
    const allActive = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.isActive, true), ne(users.id, adminId)));
    const inactiveIds = allActive
      .filter(u => !recentlyActiveIds.has(u.id))
      .map(u => u.id);
    applyFilter(inactiveIds);
  }

  // Filter by tenure — users who joined within the last N days
  if (filters.joinedWithinDays && filters.joinedWithinDays > 0) {
    const since = new Date();
    since.setDate(since.getDate() - filters.joinedWithinDays);
    const newUsers = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.isActive, true), gte(users.createdAt, since)));
    applyFilter(newUsers.map(u => u.id));
  }

  return userIds ? Array.from(userIds) : [];
}

router.get("/notifications", requireAuth, requireActiveSubscription, async (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 20, 50));

  const rows = await db
    .select({
      notification: userNotifications,
      actorUsername: users.username,
      actorFirstName: users.firstName,
      actorLastName: users.lastName,
    })
    .from(userNotifications)
    .leftJoin(users, eq(userNotifications.actorId, users.id))
    .where(eq(userNotifications.userId, req.user!.userId))
    .orderBy(desc(userNotifications.createdAt))
    .limit(limit);

  const [unreadResult] = await db
    .select({ count: count() })
    .from(userNotifications)
    .where(
      and(
        eq(userNotifications.userId, req.user!.userId),
        eq(userNotifications.isRead, false)
      )
    );

  const notifications = rows.map((r) => ({
    ...r.notification,
    createdAt: r.notification.createdAt.toISOString(),
    actor: r.actorUsername
      ? {
          username: r.actorUsername,
          firstName: r.actorFirstName,
          lastName: r.actorLastName,
        }
      : null,
  }));

  return ok(res, { notifications, unreadCount: unreadResult.count });
});

router.patch("/notifications/:id/read", requireAuth, requireActiveSubscription, async (req, res) => {
  const id = Number(req.params.id);
  if (isNaN(id)) return error(res, "Invalid ID", 400);

  const [notification] = await db
    .update(userNotifications)
    .set({ isRead: true })
    .where(
      and(
        eq(userNotifications.id, id),
        eq(userNotifications.userId, req.user!.userId)
      )
    )
    .returning();

  if (!notification) return error(res, "Notification not found", 404);
  return ok(res, { ...notification, createdAt: notification.createdAt.toISOString() });
});

router.post("/notifications/read-all", requireAuth, requireActiveSubscription, async (req, res) => {
  await db
    .update(userNotifications)
    .set({ isRead: true })
    .where(
      and(
        eq(userNotifications.userId, req.user!.userId),
        eq(userNotifications.isRead, false)
      )
    );

  return ok(res, { message: "All notifications marked as read" });
});

router.get("/notifications/preferences", requireAuth, requireActiveSubscription, async (req, res) => {
  const [profile] = await db.select().from(userProfiles)
    .where(eq(userProfiles.userId, req.user!.userId)).limit(1);

  let prefs = { ...DEFAULT_PREFERENCES };
  if (profile?.notificationPreferences) {
    try {
      const saved = JSON.parse(profile.notificationPreferences);
      prefs = { ...prefs, ...saved };
    } catch {}
  }

  return ok(res, prefs);
});

router.patch("/notifications/preferences", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = preferencesSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [profile] = await db.select().from(userProfiles)
    .where(eq(userProfiles.userId, req.user!.userId)).limit(1);

  let current = { ...DEFAULT_PREFERENCES };
  if (profile?.notificationPreferences) {
    try {
      const saved = JSON.parse(profile.notificationPreferences);
      current = { ...current, ...saved };
    } catch {}
  }

  const updated = { ...current, ...parsed.data };

  if (profile) {
    await db.update(userProfiles)
      .set({ notificationPreferences: JSON.stringify(updated), updatedAt: new Date() })
      .where(eq(userProfiles.userId, req.user!.userId));
  } else {
    await db.insert(userProfiles).values({
      userId: req.user!.userId,
      notificationPreferences: JSON.stringify(updated),
    });
  }

  return ok(res, updated);
});

router.post("/notifications/system", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = systemNotificationSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { title, body } = parsed.data;

  const allUsers = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.isActive, true), ne(users.id, req.user!.userId)));

  if (allUsers.length === 0) {
    return ok(res, { recipientCount: 0, message: "No active members to notify." });
  }

  const adminId = req.user!.userId;
  for (const u of allUsers) {
    createNotification({
      userId: u.id,
      type: "system",
      title,
      body: body || null,
      actorId: adminId,
    }).catch(() => {});
  }

  return ok(res, {
    recipientCount: allUsers.length,
    message: `System notification sent to ${allUsers.length} member(s).`,
  }, 201);
});

router.post("/admin/broadcast/preview", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = broadcastSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const recipientIds = await getFilteredUserIds(req.user!.userId, parsed.data.audience);
  return ok(res, { recipientCount: recipientIds.length });
});

router.post("/admin/broadcast", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = broadcastSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { deliveryMode, title, body, audience } = parsed.data;
  const adminId = req.user!.userId;

  const recipientIds = await getFilteredUserIds(adminId, audience);

  if (recipientIds.length === 0) {
    return ok(res, { recipientCount: 0, message: "No members matched the selected filters." });
  }

  if (deliveryMode === "notification") {
    const notifications = recipientIds.map((userId) => ({
      userId,
      type: "system" as const,
      title,
      body: body || null,
      actorId: adminId,
    }));

    const BATCH_SIZE = 100;
    const inserted: typeof userNotifications.$inferSelect[] = [];
    for (let i = 0; i < notifications.length; i += BATCH_SIZE) {
      const batch = notifications.slice(i, i + BATCH_SIZE);
      const results = await db.insert(userNotifications).values(batch).returning();
      inserted.push(...results);
    }

    for (const notif of inserted) {
      broadcastToUser(notif.userId, {
        type: "notification",
        data: { ...notif, createdAt: notif.createdAt.toISOString() },
      });
    }

    return ok(res, {
      recipientCount: recipientIds.length,
      message: `Notification sent to ${recipientIds.length} member(s).`,
    }, 201);
  }

  if (deliveryMode === "dm") {
    const messageContent = body ? `**${title}**\n\n${body}` : title;
    let sentCount = 0;
    let failedCount = 0;

    for (const recipientId of recipientIds) {
      try {
        const result = await db.transaction(async (tx) => {
          const existing = await tx
            .select({ conversationId: conversationParticipants.conversationId })
            .from(conversationParticipants)
            .innerJoin(conversations, eq(conversationParticipants.conversationId, conversations.id))
            .where(
              and(
                eq(conversations.type, "dm"),
                inArray(conversationParticipants.userId, [adminId, recipientId])
              )
            );

          const convCounts: Record<string, number> = {};
          for (const row of existing) {
            convCounts[row.conversationId] = (convCounts[row.conversationId] || 0) + 1;
          }
          const existingConvId = Object.entries(convCounts).find(([, c]) => c === 2)?.[0];

          let conversationId: string;
          if (existingConvId) {
            conversationId = existingConvId;
          } else {
            const convId = generateId();
            await tx.insert(conversations).values({
              id: convId,
              type: "dm",
              createdBy: adminId,
            });
            await tx.insert(conversationParticipants).values([
              { conversationId: convId, userId: adminId, role: "owner" },
              { conversationId: convId, userId: recipientId, role: "member" },
            ]);
            conversationId = convId;
          }

          const msgId = generateId();
          const preview = messageContent.substring(0, 100);
          const now = new Date();

          await tx.insert(messages).values({
            id: msgId,
            conversationId,
            senderId: adminId,
            content: messageContent,
            type: "text",
          });

          await tx.update(conversations).set({
            lastMessageAt: now,
            lastMessagePreview: preview,
            messageCount: sql`${conversations.messageCount} + 1`,
          }).where(eq(conversations.id, conversationId));

          await tx.update(conversationParticipants).set({ lastReadAt: now })
            .where(and(
              eq(conversationParticipants.conversationId, conversationId),
              eq(conversationParticipants.userId, adminId)
            ));

          const [notif] = await tx.insert(userNotifications).values({
            userId: recipientId,
            type: "message",
            title: "New message",
            body: preview,
            relatedId: conversationId,
            relatedType: "conversation",
            actorId: adminId,
          }).returning();

          return { conversationId, msgId, preview, now, notif };
        });

        broadcastToConversation(result.conversationId, {
          type: "new_message",
          data: {
            id: result.msgId,
            conversationId: result.conversationId,
            senderId: adminId,
            content: messageContent,
            type: "text",
            mediaUrl: null,
            parentMessageId: null,
            replyCount: 0,
            reactions: null,
            createdAt: result.now.toISOString(),
          },
        }, adminId);

        broadcastToUser(recipientId, {
          type: "notification",
          data: { ...result.notif, createdAt: result.notif.createdAt.toISOString() },
        });

        broadcastToUser(recipientId, {
          type: "unread_count_update",
          data: {},
        });

        sentCount++;
      } catch {
        failedCount++;
      }
    }

    return ok(res, {
      recipientCount: sentCount,
      failedCount,
      message: failedCount > 0
        ? `Direct message sent to ${sentCount} member(s). ${failedCount} failed.`
        : `Direct message sent to ${sentCount} member(s).`,
    }, 201);
  }

  return error(res, "Invalid delivery mode", 400);
});

const registerDeviceSchema = z.object({
  token: z.string().min(1).max(500),
  platform: z.enum(["ios", "android", "web"]),
});

router.post("/notifications/register-device", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = registerDeviceSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { token, platform } = parsed.data;
  const userId = req.user!.userId;

  const existing = await db
    .select({ id: devicePushTokens.id })
    .from(devicePushTokens)
    .where(and(eq(devicePushTokens.token, token), eq(devicePushTokens.userId, userId)))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(devicePushTokens)
      .set({ isActive: true, updatedAt: new Date() })
      .where(eq(devicePushTokens.id, existing[0].id));
    return ok(res, { registered: true, updated: true });
  }

  await db
    .update(devicePushTokens)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(eq(devicePushTokens.token, token), ne(devicePushTokens.userId, userId)));

  await db.insert(devicePushTokens).values({
    userId,
    token,
    platform,
  });

  return ok(res, { registered: true, updated: false });
});

router.post("/notifications/test-self", requireAuth, requireRole("admin"), async (req, res) => {
  const userId = req.user!.userId;

  const tokens = await db
    .select({ id: devicePushTokens.id, platform: devicePushTokens.platform })
    .from(devicePushTokens)
    .where(and(eq(devicePushTokens.userId, userId), eq(devicePushTokens.isActive, true)));

  if (tokens.length === 0) {
    return error(res, "No active push tokens registered for your account. Open the app on your device and ensure push permission is granted.", 400);
  }

  const result = await sendPushToUser(userId, {
    title: "Test push from Lions Not Sheep",
    body: "If you can see this notification on your phone, push delivery is working end-to-end.",
    data: { url: "/app" },
  });

  return ok(res, {
    deviceCount: tokens.length,
    sent: result.sent,
    failed: result.failed,
    message: result.sent > 0
      ? `Push sent to ${result.sent} of ${tokens.length} device(s).`
      : `Failed to deliver to all ${tokens.length} device(s). Check server logs for APNs error reasons.`,
  });
});

router.delete("/notifications/unregister-device", requireAuth, requireActiveSubscription, async (req, res) => {
  const parsed = z.object({ token: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  await db
    .update(devicePushTokens)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(eq(devicePushTokens.token, parsed.data.token), eq(devicePushTokens.userId, req.user!.userId)));

  return ok(res, { unregistered: true });
});

router.get("/admin/broadcast/filters", requireAuth, requireRole("admin"), async (req, res) => {
  const plans = await db.select({
    id: subscriptionPlans.id,
    name: subscriptionPlans.name,
  }).from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));

  const roles = await db.select({
    id: memberRoles.id,
    name: memberRoles.name,
    color: memberRoles.color,
  }).from(memberRoles).where(eq(memberRoles.isActive, true));

  return ok(res, { plans, roles });
});

export default router;
