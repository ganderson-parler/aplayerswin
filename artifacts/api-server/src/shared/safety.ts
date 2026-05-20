import { db } from "@workspace/db";
import { userBlocks, contentHides, users } from "@workspace/db/schema";
import { eq, or, and, sql } from "drizzle-orm";

/**
 * Returns the union of all userIds the viewer has blocked OR who have blocked
 * the viewer. Apple App Review Guideline 1.2 requires symmetric blocking:
 * neither party should see the other's content. Use this set to filter feed,
 * comments, DMs, member directory, mentions, and push targets.
 */
export async function getBlockedUserIdsBi(viewerId: number | null | undefined): Promise<Set<number>> {
  if (!viewerId) return new Set();
  const rows = await db
    .select({ a: userBlocks.blockerId, b: userBlocks.blockedId })
    .from(userBlocks)
    .where(or(eq(userBlocks.blockerId, viewerId), eq(userBlocks.blockedId, viewerId)));
  const ids = new Set<number>();
  for (const r of rows) {
    if (r.a === viewerId) ids.add(r.b);
    if (r.b === viewerId) ids.add(r.a);
  }
  return ids;
}

export async function isBlockedBetween(a: number, b: number): Promise<boolean> {
  if (a === b) return false;
  const [row] = await db
    .select({ id: userBlocks.id })
    .from(userBlocks)
    .where(
      or(
        and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)),
        and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a)),
      ),
    )
    .limit(1);
  return !!row;
}

export async function getHiddenTargets(
  viewerId: number | null | undefined,
  targetType: "card" | "comment" | "user" | "message",
): Promise<Set<string>> {
  if (!viewerId) return new Set();
  const rows = await db
    .select({ targetId: contentHides.targetId })
    .from(contentHides)
    .where(and(eq(contentHides.userId, viewerId), eq(contentHides.targetType, targetType)));
  return new Set(rows.map((r) => r.targetId));
}

/**
 * Returns the set of userIds that have either been soft-deleted, banned, or
 * who have requested account deletion (and are now in their 7-day grace
 * period). These users should be hidden from listings and rendered as
 * "Removed Member" placeholders in DM history. Listing them while their
 * deletion is pending is the in-app analogue of the immediate hide that
 * Apple Guideline 5.1.1(v) calls for — the hard wipe runs once the grace
 * window expires (see MOBILE_BUILD.md).
 */
export async function getRemovedUserIds(): Promise<Set<number>> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`${users.deletedAt} IS NOT NULL OR ${users.bannedAt} IS NOT NULL OR ${users.deletionRequestedAt} IS NOT NULL`);
  return new Set(rows.map((r) => r.id));
}

export function generateTicketCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}
