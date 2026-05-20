import { db } from "@workspace/db";
import { users } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import type { JwtPayload } from "./auth";

export async function getUserComplimentaryAccess(userId: number): Promise<boolean> {
  const [user] = await db.select({ complimentaryAccess: users.complimentaryAccess })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user?.complimentaryAccess ?? false;
}

interface GateContext {
  userId: number | null;
  role: string | null;
  isAuthenticated: boolean;
  purchasedCardIds?: Set<string>;
  complimentaryAccess?: boolean;
}

export function buildGateContext(user?: JwtPayload, purchasedCardIds?: Set<string>, complimentaryAccess?: boolean): GateContext {
  return {
    userId: user?.userId ?? null,
    role: user?.role ?? null,
    isAuthenticated: !!user,
    purchasedCardIds,
    complimentaryAccess,
  };
}

export function checkCardAccess(
  card: { id?: string; visibility: string | null; authorId: number; status: string; type?: string },
  ctx: GateContext
): { allowed: boolean; reason?: string } {
  if (ctx.role === "admin") return { allowed: true };
  if (card.authorId === ctx.userId) return { allowed: true };

  if (card.status !== "published") {
    return { allowed: false, reason: "Content not available" };
  }

  if (card.type === "product" && card.id && ctx.purchasedCardIds?.has(card.id)) {
    return { allowed: true };
  }

  switch (card.visibility) {
    case "public":
      return { allowed: true };
    case "members":
      return ctx.isAuthenticated
        ? { allowed: true }
        : { allowed: false, reason: "Members only" };
    case "paid":
      if (ctx.complimentaryAccess) return { allowed: true };
      if (card.type === "product") {
        return { allowed: false, reason: "Purchase required" };
      }
      return { allowed: false, reason: "Premium content — upgrade to access" };
    case "private":
      return { allowed: false, reason: "Private content" };
    default:
      return { allowed: true };
  }
}

export function redactGatedCard<T extends Record<string, unknown>>(
  card: T
): T & { isGated: boolean; gateReason: string } {
  return {
    ...card,
    content: null,
    mediaUrls: null,
    metadata: null,
    isGated: true,
    gateReason: "Premium content — upgrade to access",
  };
}
