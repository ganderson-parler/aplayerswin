import { db } from "@workspace/db";
import { userNotifications, userProfiles } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { broadcastToUser } from "../ws";
import { sendPushToUser } from "./push";

const DEFAULT_PREFERENCES: Record<string, boolean> = {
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

function buildNotificationUrl(
  type: string,
  relatedType: string | null,
  relatedId: string | null
): string | null {
  if (type === "message" && relatedType === "conversation" && relatedId) {
    return `/app/messages?conversation=${relatedId}`;
  }
  if ((type === "like" || type === "comment" || type === "reply" || type === "mention") && relatedType === "card" && relatedId) {
    return `/app?post=${relatedId}`;
  }
  if (type === "course_enrolled" || type === "quiz_result" || type === "certificate") {
    return `/app/courses`;
  }
  if (type === "referral") {
    return `/app/referrals`;
  }
  if (type === "live_stream") {
    return `/app/stream`;
  }
  return `/app`;
}

interface CreateNotificationParams {
  userId: number;
  type: string;
  title: string;
  body?: string | null;
  relatedId?: string | null;
  relatedType?: string | null;
  actorId?: number | null;
}

export async function createNotification(
  params: CreateNotificationParams
): Promise<boolean> {
  const { userId, type, title, body, relatedId, relatedType, actorId } = params;

  const [profile] = await db
    .select({ notificationPreferences: userProfiles.notificationPreferences })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  let prefs = { ...DEFAULT_PREFERENCES };
  if (profile?.notificationPreferences) {
    try {
      const raw = profile.notificationPreferences;
      const saved = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (saved && typeof saved === "object") {
        prefs = { ...prefs, ...saved };
      }
    } catch {}
  }

  if (prefs[type] === false) {
    return false;
  }

  const [notif] = await db
    .insert(userNotifications)
    .values({
      userId,
      type,
      title,
      body: body || null,
      relatedId: relatedId || null,
      relatedType: relatedType || null,
      actorId: actorId || null,
    })
    .returning();

  broadcastToUser(userId, {
    type: "notification",
    data: { ...notif, createdAt: notif.createdAt.toISOString() },
  });

  const pushUrl = buildNotificationUrl(type, relatedType || null, relatedId || null);
  sendPushToUser(userId, {
    title,
    body: body || undefined,
    data: {
      type,
      notificationId: String(notif.id),
      ...(relatedId ? { relatedId } : {}),
      ...(relatedType ? { relatedType } : {}),
      ...(pushUrl ? { url: pushUrl } : {}),
    },
  }, actorId || undefined).catch(() => {});

  return true;
}
