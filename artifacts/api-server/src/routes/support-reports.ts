import { Router, type IRouter } from "express";
import { eq, desc, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import { supportReports } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";

const router: IRouter = Router();

/**
 * GET /api/admin/support-reports — admin-only.
 *
 * Reads from the `support_reports` table for any historical snapshots
 * that were collected before customer self-submission was disabled.
 * The table and viewer remain in place so we can revive collection
 * (e.g. via an admin "import snapshot" flow) without a migration.
 *
 * Query params:
 *   - `ticketCode` — exact match lookup (returns at most one row)
 *   - `limit`, `cursor` — standard pagination (newest first)
 *
 * Note: the public `POST /api/support-reports` submission endpoint was
 * intentionally removed — bug reports now flow through normal support
 * channels (email, DMs) where the user pastes a Copy-as-JSON snapshot
 * from the in-app diagnostics screen.
 */
router.get("/admin/support-reports", requireAuth, requireRole("admin"), async (req, res) => {
  const ticketCodeRaw = typeof req.query.ticketCode === "string" ? req.query.ticketCode.trim().toUpperCase() : "";

  if (ticketCodeRaw) {
    const rows = await db
      .select()
      .from(supportReports)
      .where(eq(supportReports.ticketCode, ticketCodeRaw))
      .limit(1);
    return ok(res, { data: rows, nextCursor: null, hasMore: false });
  }

  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>, 25, 100);
  const cursorDate = cursor ? new Date(cursor) : null;

  const rows = await db
    .select()
    .from(supportReports)
    .where(cursorDate && !isNaN(cursorDate.getTime()) ? lt(supportReports.createdAt, cursorDate) : undefined)
    .orderBy(desc(supportReports.createdAt))
    .limit(limit + 1);

  const response = buildPaginatedResponse(rows, limit, (r) => r.createdAt.toISOString());
  return ok(res, response);
});

export default router;
