import { Router, type IRouter } from "express";
import { z } from "zod";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { contentFilterWords, contentFilterAudit, users } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { invalidateContentFilterCache } from "../lib/content-filter";

const router: IRouter = Router();

const MAX_WORD_LENGTH = 200;
const MAX_WORDS = 200;

const addWordSchema = z.object({
  word: z.string().min(1).max(MAX_WORD_LENGTH),
});

router.get("/admin/content-filter/words", requireAuth, requireRole("admin"), async (_req, res) => {
  const rows = await db
    .select({
      id: contentFilterWords.id,
      word: contentFilterWords.word,
      createdAt: contentFilterWords.createdAt,
      createdBy: contentFilterWords.createdBy,
      addedByUsername: users.username,
      addedByFirstName: users.firstName,
      addedByLastName: users.lastName,
    })
    .from(contentFilterWords)
    .leftJoin(users, eq(contentFilterWords.createdBy, users.id))
    .orderBy(desc(contentFilterWords.createdAt));

  return ok(res, {
    words: rows.map((r) => ({
      id: r.id,
      word: r.word,
      createdAt: r.createdAt.toISOString(),
      addedBy: r.createdBy
        ? {
            id: r.createdBy,
            username: r.addedByUsername,
            firstName: r.addedByFirstName,
            lastName: r.addedByLastName,
          }
        : null,
    })),
    total: rows.length,
    max: MAX_WORDS,
  });
});

function isUniqueViolation(err: unknown): boolean {
  // Drizzle wraps pg errors in _DrizzleQueryError; the original pg error
  // (which carries `code: "23505"` for unique violations) lives on `.cause`,
  // possibly nested. Walk the chain so we can map it back to a 409.
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === "object" && current !== null) {
      if ((current as { code?: string }).code === "23505") return true;
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return false;
}

router.post("/admin/content-filter/words", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = addWordSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Word is required (1-200 chars).", 400);

  const word = parsed.data.word.trim().toLowerCase();
  if (!word) return error(res, "Word cannot be empty.", 400);
  if (word.length > MAX_WORD_LENGTH) return error(res, `Word must be ${MAX_WORD_LENGTH} characters or fewer.`, 400);

  // Run the count check + insert + audit in one transaction so concurrent
  // adds can't both squeeze past the MAX_WORDS gate. The DB-level unique
  // index on `word` is the canonical dedupe; we still pre-check for a nice
  // 409, but the catch below covers the race window between check and insert.
  //
  // We also take a Postgres transaction-scoped advisory lock so two admins
  // can never have their count(*) reads interleave around the MAX_WORDS
  // boundary — without the lock, both could see (MAX_WORDS - 1) and both
  // insert, ending up at (MAX_WORDS + 1). The lock id is an arbitrary
  // constant unique to this resource; it auto-releases at COMMIT/ROLLBACK.
  const CONTENT_FILTER_WRITE_LOCK = 7321001;
  let inserted: { id: number; word: string; createdAt: Date };
  try {
    inserted = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${CONTENT_FILTER_WRITE_LOCK})`);
      const [{ value: total }] = await tx
        .select({ value: sql<number>`count(*)::int` })
        .from(contentFilterWords);
      if (total >= MAX_WORDS) {
        throw new Error(`__LIMIT__:Limit reached: at most ${MAX_WORDS} entries.`);
      }
      const [row] = await tx
        .insert(contentFilterWords)
        .values({ word, createdBy: req.user!.userId })
        .returning();
      await tx.insert(contentFilterAudit).values({
        action: "add",
        word,
        actorId: req.user!.userId,
      });
      return row;
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.startsWith("__LIMIT__:")) {
      return error(res, err.message.slice("__LIMIT__:".length), 400);
    }
    if (isUniqueViolation(err)) {
      return error(res, "That word is already on the list.", 409);
    }
    throw err;
  }

  await invalidateContentFilterCache();

  return ok(res, {
    id: inserted.id,
    word: inserted.word,
    createdAt: inserted.createdAt.toISOString(),
  }, 201);
});

router.delete("/admin/content-filter/words/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return error(res, "Invalid id.", 400);

  const removed = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: contentFilterWords.id, word: contentFilterWords.word })
      .from(contentFilterWords)
      .where(eq(contentFilterWords.id, id))
      .limit(1);
    if (!existing) return null;

    await tx.delete(contentFilterWords).where(eq(contentFilterWords.id, id));
    await tx.insert(contentFilterAudit).values({
      action: "remove",
      word: existing.word,
      actorId: req.user!.userId,
    });
    return existing;
  });

  if (!removed) return error(res, "Word not found.", 404);

  await invalidateContentFilterCache();

  return ok(res, { success: true });
});

export default router;
