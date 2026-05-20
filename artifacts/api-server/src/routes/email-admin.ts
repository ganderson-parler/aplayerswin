import { Router, type IRouter } from "express";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";
import {
  isEmailConfigured,
  getEmailHealth,
  getSendGridActivity,
  getSendGridStats,
  getSendGridTemplates,
  getSendGridSenders,
} from "../services/email";

const router: IRouter = Router();

// GET /email/admin/health — admin-only detailed transactional email health.
// Reports configuration status, last success/failure timestamps, last error
// message, and totals since process start. Allows admins to see at a glance
// whether transactional email is currently working in production.
router.get("/email/admin/health", requireAuth, requireRole("admin"), (_req, res) => {
  return ok(res, getEmailHealth());
});

// Middleware: all email admin endpoints require SendGrid to be configured
function requireSendGrid(req: any, res: any, next: any) {
  if (!isEmailConfigured()) {
    return error(res, "SendGrid is not configured. Set the SENDGRID_API_KEY environment variable.", 503);
  }
  next();
}

// GET /email/admin/activity — recent email activity from SendGrid
router.get("/email/admin/activity", requireAuth, requireRole("admin"), requireSendGrid, async (req, res) => {
  try {
    const params: Record<string, string> = {};
    if (req.query.to_email) params.to_email = String(req.query.to_email);
    if (req.query.subject) params.subject = String(req.query.subject);
    if (req.query.query) params.query = String(req.query.query);
    if (req.query.limit) params.limit = String(req.query.limit);

    const data = await getSendGridActivity(params);
    return ok(res, data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch activity";
    return error(res, message, 502);
  }
});

// GET /email/admin/stats — aggregate delivery stats
router.get("/email/admin/stats", requireAuth, requireRole("admin"), requireSendGrid, async (req, res) => {
  try {
    const params: Record<string, string> = {};
    if (req.query.start_date) params.start_date = String(req.query.start_date);
    if (req.query.end_date) params.end_date = String(req.query.end_date);

    if (!params.start_date || !params.end_date) {
      const now = new Date();
      params.end_date = params.end_date || now.toISOString().split("T")[0];
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      params.start_date = params.start_date || thirtyDaysAgo.toISOString().split("T")[0];
    }

    const data = await getSendGridStats(params);
    return ok(res, data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch stats";
    return error(res, message, 502);
  }
});

// GET /email/admin/templates — list dynamic templates
router.get("/email/admin/templates", requireAuth, requireRole("admin"), requireSendGrid, async (req, res) => {
  try {
    const data = await getSendGridTemplates();
    return ok(res, data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch templates";
    return error(res, message, 502);
  }
});

// GET /email/admin/senders — list verified senders
// SendGrid accounts are often shared across multiple brands. To keep this
// admin tab scoped to senders that belong to *this* app, set
// SENDGRID_SENDER_ALLOWLIST in the environment to a comma-separated list
// of from_email addresses (e.g. "support@lionsnotsheepden.com,noreply@lionsnotsheepbrotherhood.com").
// If unset, all senders on the SendGrid account are returned.
router.get("/email/admin/senders", requireAuth, requireRole("admin"), requireSendGrid, async (req, res) => {
  try {
    const data = (await getSendGridSenders()) as { results?: Array<{ from_email?: string }> } | null;

    const allowlistRaw = process.env.SENDGRID_SENDER_ALLOWLIST || "";
    const allowlist = allowlistRaw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    if (allowlist.length === 0 || !data || !Array.isArray(data.results)) {
      return ok(res, data);
    }

    const filtered = data.results.filter((s) => {
      const from = (s?.from_email || "").toLowerCase();
      return from.length > 0 && allowlist.includes(from);
    });

    return ok(res, { ...data, results: filtered });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to fetch senders";
    return error(res, message, 502);
  }
});

export default router;
