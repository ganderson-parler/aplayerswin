import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { users } from "@workspace/db/schema";

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET environment variable is required but was not provided.");
}

const JWT_SECRET = process.env.SESSION_SECRET;

export interface JwtPayload {
  userId: number;
  email: string;
  role: string;
  mustChangePassword?: boolean;
}

const PASSWORD_CHANGE_ALLOWED_PATHS = [
  "/api/auth/me",
  "/api/auth/change-password",
  "/api/auth/logout",
];

// During the 7-day soft-delete grace period the only authenticated calls a
// user is allowed to make are: read their own profile (so the client can
// detect deletion state and offer to restore), cancel the deletion, or log
// out. Everything else returns 403 — this is the server-side enforcement of
// "the account is deactivated immediately" required by App Review 5.1.1(v),
// regardless of whether the JWT is still within its 7-day expiry.
const DELETION_GRACE_ALLOWED_PATHS = [
  "/api/auth/me",
  "/api/auth/logout",
  "/api/safety/account/delete/cancel",
  "/api/safety/account/delete/status",
];

function isPasswordChangePath(req: Request): boolean {
  const url = (req.originalUrl || req.url || "").split("?")[0];
  return PASSWORD_CHANGE_ALLOWED_PATHS.some((p) => url === p);
}

function isDeletionGraceAllowedPath(req: Request): boolean {
  const url = (req.originalUrl || req.url || "").split("?")[0];
  return DELETION_GRACE_ALLOWED_PATHS.some((p) => url === p);
}

// Tiny in-memory cache so we don't hit the DB on every authed request. The
// TTL is short — 30 s — so a deletion request becomes globally effective
// quickly without making the auth path a database hot-spot.
type AccountState = {
  role: string;
  deletionRequestedAt: Date | null;
  deletedAt: Date | null;
  isActive: boolean;
  bannedAt: Date | null;
  suspendedUntil: Date | null;
};
const accountStateCache = new Map<number, { expiresAt: number } & AccountState>();
const ACCOUNT_STATE_TTL_MS = 30 * 1000;

export function invalidateAccountStateCache(userId: number): void {
  accountStateCache.delete(userId);
}

async function loadAccountState(userId: number): Promise<AccountState | null> {
  const cached = accountStateCache.get(userId);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return {
      role: cached.role,
      deletionRequestedAt: cached.deletionRequestedAt,
      deletedAt: cached.deletedAt,
      isActive: cached.isActive,
      bannedAt: cached.bannedAt,
      suspendedUntil: cached.suspendedUntil,
    };
  }
  const [row] = await db
    .select({
      role: users.role,
      deletionRequestedAt: users.deletionRequestedAt,
      deletedAt: users.deletedAt,
      isActive: users.isActive,
      bannedAt: users.bannedAt,
      suspendedUntil: users.suspendedUntil,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  const state: AccountState = {
    role: row.role ?? "member",
    deletionRequestedAt: row.deletionRequestedAt,
    deletedAt: row.deletedAt,
    isActive: row.isActive ?? true,
    bannedAt: row.bannedAt,
    suspendedUntil: row.suspendedUntil,
  };
  accountStateCache.set(userId, { expiresAt: now + ACCOUNT_STATE_TTL_MS, ...state });
  return state;
}

// Apply moderation/lifecycle gates on every authed request so admin
// sanctions (suspend / ban / delete) take effect within the cache TTL even
// for clients holding a still-valid JWT. Required by App Review 5.1.1(v):
// admin actions must be immediately effective regardless of session state.
async function enforceAccountGate(req: Request, res: Response): Promise<boolean> {
  if (!req.user) return true;
  const state = await loadAccountState(req.user.userId);
  if (!state) {
    res.status(401).json({ error: "Account not found", code: "ACCOUNT_NOT_FOUND" });
    return false;
  }
  if (state.deletedAt) {
    res.status(410).json({ error: "Account permanently deleted.", code: "ACCOUNT_DELETED" });
    return false;
  }
  if (state.deletionRequestedAt && !isDeletionGraceAllowedPath(req)) {
    res.status(403).json({
      error: "Your account is scheduled for deletion. Sign in and visit Settings → Safety & Account → Delete Account to cancel, or contact support.",
      code: "ACCOUNT_DELETION_PENDING",
      deletionRequestedAt: state.deletionRequestedAt.toISOString(),
    });
    return false;
  }
  if (state.bannedAt) {
    res.status(403).json({
      error: "This account has been permanently banned for violating our Code of Conduct. Contact support@lionsnotsheepden.com if you believe this was in error.",
      code: "ACCOUNT_BANNED",
      bannedAt: state.bannedAt.toISOString(),
    });
    return false;
  }
  if (state.suspendedUntil && state.suspendedUntil.getTime() > Date.now()) {
    res.status(403).json({
      error: "This account is temporarily suspended. Access will be restored after the suspension ends.",
      code: "ACCOUNT_SUSPENDED",
      suspendedUntil: state.suspendedUntil.toISOString(),
    });
    return false;
  }
  if (!state.isActive) {
    res.status(403).json({ error: "This account is inactive.", code: "ACCOUNT_INACTIVE" });
    return false;
  }
  // Always use the DB role (via cache) rather than the stale JWT claim so that
  // admin promotions/demotions take effect within the cache TTL (≤ 30 s)
  // without requiring the affected user to log out and back in.
  req.user.role = state.role;
  return true;
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    const token = authHeader.split(" ")[1];
    req.user = verifyToken(token);
    if (req.user.mustChangePassword && !isPasswordChangePath(req)) {
      res.status(403).json({ error: "Password change required", code: "PASSWORD_CHANGE_REQUIRED" });
      return;
    }
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }
  enforceAccountGate(req, res).then((ok) => { if (ok) next(); }).catch(() => {
    res.status(500).json({ error: "Auth check failed" });
  });
}

export function requireAuthWithQueryToken(req: Request, res: Response, next: NextFunction): void {
  let token: string | null = null;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.split(" ")[1];
  }

  if (!token) {
    const queryToken = req.query.token;
    if (typeof queryToken === "string" && queryToken.length > 0) {
      token = queryToken;
    }
  }

  if (!token) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    req.user = verifyToken(token);
    if (req.user.mustChangePassword && !isPasswordChangePath(req)) {
      res.status(403).json({ error: "Password change required", code: "PASSWORD_CHANGE_REQUIRED" });
      return;
    }
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }
  enforceAccountGate(req, res).then((ok) => { if (ok) next(); }).catch(() => {
    res.status(500).json({ error: "Auth check failed" });
  });
}

export function requireRole(role: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  };
}

export function optionalAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    next();
    return;
  }
  try {
    const token = authHeader.split(" ")[1];
    req.user = verifyToken(token);
  } catch {
    // Invalid token on an optional-auth route → treat as anonymous.
    next();
    return;
  }
  // Apply the same lifecycle gate as requireAuth so a banned/suspended/
  // soft-deleted user cannot keep using authenticated optional-auth
  // endpoints. If the gate rejects, it has already written the response;
  // if it passes, continue. On unexpected errors, drop auth context and
  // continue anonymously rather than 500ing on a public endpoint.
  enforceAccountGate(req, res)
    .then((ok) => {
      if (ok) next();
    })
    .catch(() => {
      req.user = undefined;
      next();
    });
}
