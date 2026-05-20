import type { Response } from "express";
import { db } from "@workspace/db";
import { contentFilterWords } from "@workspace/db/schema";
import { count, desc } from "drizzle-orm";
import seedWordList from "./content-filter-words.json";

// Pre-publication content filter for App Review Guideline 1.2.
// Returns 422 with { error, blockedWord, message } on a match.
//
// The active word list lives in the `content_filter_words` table and is
// admin-managed via /admin/safety. We keep an in-memory cache that is
// rebuilt on boot and after every admin add/remove. `findBlockedTerm`
// stays synchronous so existing call sites don't change.

let PHRASE_BLOCKS: string[] = [];
let WORD_BLOCKS: string[] = [];

function rebuildCache(words: string[]): void {
  const cleaned = words
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length > 0);
  PHRASE_BLOCKS = cleaned.filter((t) => t.includes(" "));
  WORD_BLOCKS = cleaned.filter((t) => !t.includes(" "));
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2028-\u202f\ufeff]/g, "")
    .replace(/[0]/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/[3]/g, "e")
    .replace(/[4@]/g, "a")
    .replace(/[5$]/g, "s")
    .replace(/[7]/g, "t");
}

/**
 * Returns the first blocked term found in the text, or null if the text is
 * clean. The returned value is the canonical entry from the word list (not
 * the user's leetspeak variant), which keeps moderator-facing summaries
 * consistent.
 */
export function findBlockedTerm(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = normalize(text);
  for (const phrase of PHRASE_BLOCKS) {
    if (normalized.includes(phrase)) return phrase;
  }
  for (const word of WORD_BLOCKS) {
    const re = new RegExp(`\\b${escapeRegex(word)}\\b`);
    if (re.test(normalized)) return word;
  }
  return null;
}

export function isContentBlocked(text: string | null | undefined): boolean {
  return findBlockedTerm(text) !== null;
}

export const CONTENT_FILTER_REJECTION_MESSAGE =
  "Your post couldn't be published because it contains content that violates our Community Guidelines. Please revise and try again.";

/**
 * Send the canonical 422 response for a content-filter rejection. The
 * payload shape is the contract every client surface (CreatePostForm,
 * MessageComposer, ProfileEditor, ReportDialog) reads from.
 */
export function respondContentBlocked(res: Response, blockedWord: string) {
  return res.status(422).json({
    error: CONTENT_FILTER_REJECTION_MESSAGE,
    blockedWord,
    message: CONTENT_FILTER_REJECTION_MESSAGE,
  });
}

// Serialize rebuilds so two concurrent admin writes can't interleave their
// reload-and-assign and leave the cache reflecting an older snapshot. We
// also coalesce: if a rebuild is requested while one is already running,
// schedule exactly one follow-up rebuild after it finishes (any extra
// requests in between collapse into that single follow-up).
let rebuildInFlight: Promise<void> | null = null;
let rebuildQueued = false;

async function runRebuild(): Promise<void> {
  const rows = await db
    .select({ word: contentFilterWords.word })
    .from(contentFilterWords)
    .orderBy(desc(contentFilterWords.createdAt));
  rebuildCache(rows.map((r) => r.word));
}

/**
 * Reload the in-memory cache from the database. Called after every admin
 * add/remove and once on boot. Safe to call concurrently — overlapping
 * callers share an in-flight rebuild and the next one is coalesced.
 */
export async function invalidateContentFilterCache(): Promise<void> {
  if (rebuildInFlight) {
    rebuildQueued = true;
    await rebuildInFlight;
    if (rebuildQueued) {
      // Someone else already kicked off the follow-up; ride along.
      return;
    }
    return;
  }
  rebuildInFlight = (async () => {
    try {
      await runRebuild();
      while (rebuildQueued) {
        rebuildQueued = false;
        await runRebuild();
      }
    } finally {
      rebuildInFlight = null;
    }
  })();
  await rebuildInFlight;
}

function loadJsonSeedIntoCache(): void {
  const seed = (seedWordList.words ?? [])
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length > 0);
  rebuildCache(seed);
}

/**
 * On boot: if the table is empty, seed it from the bundled JSON so the
 * first deploy of this change preserves current behavior. Then load the
 * cache from the DB. Safe to call multiple times.
 *
 * Fail-closed semantics: if the DB load fails for any reason (table doesn't
 * exist yet, transient connectivity, etc.), we fall back to populating the
 * cache from the bundled JSON seed so content filtering coverage is never
 * silently zero. Caller is expected to log the failure.
 */
export async function ensureContentFilterReady(): Promise<void> {
  try {
    const [{ value }] = await db
      .select({ value: count() })
      .from(contentFilterWords);
    if (value === 0) {
      const seed = (seedWordList.words ?? [])
        .map((w) => w.trim().toLowerCase())
        .filter((w) => w.length > 0);
      if (seed.length > 0) {
        await db
          .insert(contentFilterWords)
          .values(seed.map((word) => ({ word, createdBy: null })))
          .onConflictDoNothing();
      }
    }
    await invalidateContentFilterCache();
  } catch (err) {
    loadJsonSeedIntoCache();
    throw err;
  }
}
