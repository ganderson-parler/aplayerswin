import { nanoid } from "nanoid";
import type { Response } from "express";

export function generateId(size = 21): string {
  return nanoid(size);
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function ok(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ data });
}

export function error(
  res: Response,
  message: string,
  status = 400,
  extra?: Record<string, unknown>,
) {
  return res.status(status).json({ error: message, ...(extra ?? {}) });
}

// Returns the public origin of this app (no trailing slash). Used for any
// link this server emails to a user (password resets, invites, email
// verification). Resolution order:
//   1. APP_URL                  — explicit override, always wins
//   2. REPLIT_DOMAINS           — comma-separated custom domains set by
//                                 Replit on production deployments
//   3. REPLIT_DEV_DOMAIN        — only set inside the dev workspace
//   4. http://localhost         — last-resort local fallback
// Falling back to REPLIT_DEV_DOMAIN in production caused invite links to
// point at the dev workspace URL (which only renders when the dev
// workflow is running), so REPLIT_DOMAINS is checked first.
export function getAppUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  const domains = process.env.REPLIT_DOMAINS?.split(",").map((s) => s.trim()).filter(Boolean);
  if (domains && domains.length > 0) return `https://${domains[0]}`;
  if (process.env.REPLIT_DEV_DOMAIN) return `https://${process.env.REPLIT_DEV_DOMAIN}`;
  return "http://localhost";
}
