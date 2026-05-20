import { Router, type IRouter } from "express";
import { eq, and, desc, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@workspace/db";
import { legalDocumentVersions } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";

const router: IRouter = Router();

const LEGAL_KINDS = ["coc", "terms", "privacy"] as const;
const legalKindSchema = z.enum(LEGAL_KINDS);

/**
 * GET /api/admin/legal/:kind/versions
 * List every published version of `kind` newest first. Powers the version
 * history list on /admin/legal so admins can see exactly which version is
 * live and audit when each was published.
 */
router.get(
  "/admin/legal/:kind/versions",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const parsed = legalKindSchema.safeParse(req.params.kind);
    if (!parsed.success) return error(res, "Unknown legal document kind", 404);
    const kind = parsed.data;

    const rows = await db
      .select({
        version: legalDocumentVersions.version,
        publishedAt: legalDocumentVersions.publishedAt,
        isCurrent: legalDocumentVersions.isCurrent,
        body: legalDocumentVersions.body,
      })
      .from(legalDocumentVersions)
      .where(eq(legalDocumentVersions.kind, kind))
      .orderBy(desc(legalDocumentVersions.publishedAt));

    return ok(
      res,
      rows.map((r) => ({
        version: r.version,
        body: r.body,
        publishedAt: r.publishedAt.toISOString(),
        isCurrent: r.isCurrent === 1,
      })),
    );
  },
);

const publishSchema = z.object({
  version: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9._-]+$/, "Version may contain letters, digits, '.', '_', or '-'."),
  body: z.string().min(1, "Document body cannot be empty."),
});

/**
 * POST /api/admin/legal/:kind
 * Publish a brand-new version of `kind` and atomically demote every other
 * row of the same kind to is_current=0 inside one transaction. The unique
 * (kind, version) constraint guarantees we can't accidentally publish the
 * same version twice — admins must bump the version label.
 *
 * Existing acceptance rows are intentionally left untouched. A publish
 * does NOT retroactively un-accept anyone — instead, the in-app
 * CodeOfConductGate will detect the mismatch and prompt for re-acceptance
 * the next time the member opens the app.
 */
router.post(
  "/admin/legal/:kind",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const parsedKind = legalKindSchema.safeParse(req.params.kind);
    if (!parsedKind.success) return error(res, "Unknown legal document kind", 404);
    const parsed = publishSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message ?? "Validation failed";
      return error(res, msg, 400);
    }
    const kind = parsedKind.data;
    const { version, body } = parsed.data;

    try {
      const created = await db.transaction(async (tx) => {
        // Demote every existing row of this kind. The new one will be
        // inserted with is_current=1 below — all in the same transaction
        // so a failure mid-flight leaves the prior current row in place.
        await tx
          .update(legalDocumentVersions)
          .set({ isCurrent: 0 })
          .where(
            and(
              eq(legalDocumentVersions.kind, kind),
              eq(legalDocumentVersions.isCurrent, 1),
            ),
          );

        const [row] = await tx
          .insert(legalDocumentVersions)
          .values({ kind, version, body, isCurrent: 1, publishedAt: sql`NOW()` })
          .returning();
        return row;
      });
      return ok(
        res,
        {
          kind,
          version: created.version,
          publishedAt: created.publishedAt.toISOString(),
        },
        201,
      );
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        // Unique (kind, version) violation — admin tried to reuse a label.
        return error(
          res,
          `Version "${version}" already exists for this document. Use a new version label.`,
          409,
        );
      }
      throw err;
    }
  },
);

export default router;
