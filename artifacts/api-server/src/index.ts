import { validateEnvironment } from "./lib/envValidation";

validateEnvironment();

async function ensureAdminUser(logger: any) {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminEmail || !adminPassword) return;

  try {
    const { db } = await import("@workspace/db");
    const { users } = await import("@workspace/db/schema");
    const { eq } = await import("drizzle-orm");
    const bcrypt = await import("bcrypt");

    const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, adminEmail.toLowerCase())).limit(1);
    if (existing) return;

    const hash = await bcrypt.default.hash(adminPassword, 10);
    await db.insert(users).values({
      email: adminEmail.toLowerCase(),
      username: "admin",
      passwordHash: hash,
      role: "admin",
    });
    logger.info({ email: adminEmail }, "Admin account auto-seeded");
  } catch (err) {
    logger.warn({ err }, "Admin auto-seed skipped (table may not exist yet)");
  }
}

/**
 * Idempotent setup for the stream-recordings full-text search vector. Drizzle
 * push manages the columns; the trigger function, trigger, and GIN index are
 * not represented in the schema so we install them at boot. CREATE OR REPLACE
 * + IF NOT EXISTS make this a no-op on subsequent starts.
 *
 * The trigger lives on stream_sessions and rebuilds the search_vector from
 * summary_text + key_topics + action_items whenever any of those change. The
 * recording title lives on cards and is OR-matched at query time using a
 * fresh to_tsvector(cards.title), since to_tsvector is STABLE and therefore
 * cannot live inside a Postgres GENERATED column expression.
 */
async function ensureStreamSearchVectorObjects(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { sql } = await import("drizzle-orm");
    // Task #273: ensure the transcript_text column exists before wiring
    // it into the trigger function. Idempotent — safe on every boot.
    await db.execute(sql`
      ALTER TABLE stream_sessions ADD COLUMN IF NOT EXISTS transcript_text text;
    `);
    await db.execute(sql`
      CREATE OR REPLACE FUNCTION stream_sessions_refresh_search_vector() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        NEW.search_vector := to_tsvector('english',
          coalesce(NEW.summary_text, '') || ' ' ||
          coalesce(array_to_string(NEW.key_topics, ' '), '') || ' ' ||
          coalesce(array_to_string(NEW.action_items, ' '), '') || ' ' ||
          coalesce(NEW.transcript_text, '')
        );
        RETURN NEW;
      END;
      $$;
    `);
    // Recreate the trigger atomically so we never end up with the old
    // trigger dropped but the new one not installed. Task #273 added
    // transcript_text to the trigger column list so transcript ingestion
    // also rebuilds the search vector.
    await db.execute(sql`
      DO $$
      BEGIN
        DROP TRIGGER IF EXISTS stream_sessions_search_vector_trg ON stream_sessions;
        CREATE TRIGGER stream_sessions_search_vector_trg
          BEFORE INSERT OR UPDATE OF summary_text, key_topics, action_items, transcript_text
          ON stream_sessions
          FOR EACH ROW EXECUTE FUNCTION stream_sessions_refresh_search_vector();
      END
      $$;
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS stream_sessions_search_vector_idx
        ON stream_sessions USING GIN (search_vector);
    `);
    // Backfill any rows that pre-date the trigger or were indexed before
    // transcript_text was added (so legacy recordings become searchable
    // by transcript content the moment we ingest one).
    await db.execute(sql`
      UPDATE stream_sessions
      SET search_vector = to_tsvector('english',
        coalesce(summary_text, '') || ' ' ||
        coalesce(array_to_string(key_topics, ' '), '') || ' ' ||
        coalesce(array_to_string(action_items, ' '), '') || ' ' ||
        coalesce(transcript_text, '')
      )
      WHERE search_vector IS NULL
        AND (summary_text IS NOT NULL OR key_topics IS NOT NULL OR action_items IS NOT NULL OR transcript_text IS NOT NULL);
    `);
  } catch (err) {
    logger.warn({ err }, "Stream search-vector setup skipped");
  }
}

/**
 * Idempotent seed for the three legal documents (Code of Conduct, Terms
 * of Use, Privacy Policy).
 *
 * The native checkout flow (and the web register flow) require a
 * current row of every kind so the client can submit
 * `acceptedCodeOfConductVersion`, `acceptedTermsVersion`, and
 * `acceptedPrivacyVersion` at registration time (App Review 1.2 /
 * 5.1.1(v)). Without them, the public `GET /api/legal/:kind` endpoint
 * returns null and the iOS / Android subscribe screen falls back to its
 * bundled copy — but registration would still fail because the server
 * cannot validate the submitted versions.
 *
 * On boot, for each kind, if no row is marked current we publish
 * version "1.0" with the stock body. If a row with version "1.0"
 * already exists (e.g. created manually but inadvertently flipped to
 * is_current=0) we just promote it back to current rather than
 * inserting a duplicate.
 */
async function ensureLegalDocumentsSeeded(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { legalDocumentVersions } = await import("@workspace/db/schema");
    const { eq, and, sql } = await import("drizzle-orm");

    const COC_BODY = `# Lions Not Sheep Brotherhood — Code of Conduct

  ## Our Pact
  Every member of the Lions Not Sheep Brotherhood agrees to act with honor, integrity, and brotherhood toward all other members. This Code of Conduct is the standard we hold each other to. It is not a suggestion.

  ## Zero-Tolerance Policy
  The following are grounds for immediate, permanent removal from the brotherhood, with no warning:
  - Posting or sharing sexually explicit, pornographic, or graphic violent content of any kind.
  - Hate speech or harassment based on race, religion, ethnicity, nationality, sexual orientation, gender, or disability.
  - Threats of violence, doxxing, or stalking of any member or their family.
  - Posting content depicting or promoting child exploitation. (We additionally cooperate fully with law enforcement in such cases.)
  - Impersonating another person, including other members, public figures, staff, or law enforcement.
  - Sharing copyrighted material you do not have rights to distribute.
  - Coordinated abuse (brigading), spamming, or scamming other members.

  ## Standards of Conduct
  - Speak to your brothers as you would want to be spoken to.
  - Disagreement is welcome; personal attacks are not.
  - Keep what's said in private channels private.
  - Use real, accurate information about yourself in your profile.
  - Report content or members that violate this Code using the in-app Report tool.

  ## Reporting & Moderation
  - Every member can Report any post, comment, message, or profile from the in-app menu.
  - Every report is reviewed by our moderation team, typically within 24 hours.
  - The reporter and the reported member are informed of the outcome by email when an action is taken.
  - You can Block any other member at any time. Blocking is symmetric: neither of you will see the other's content or be able to message.

  ## Account Deletion
  You can delete your account at any time from Settings → Delete Account. Deletion is held for 7 days so you can change your mind by signing back in. After 7 days, your profile, posts, comments, and direct messages are permanently removed.

  ## Support
  Questions, appeals, or moderation concerns: support@lionsnotsheepden.com — we aim to respond within one business day.

  ## Updates
  This Code may be updated as we grow. When it changes, every member is asked to re-accept the new version before continuing to use the brotherhood. The current version and date are shown at the top of this page.

  — The Lions Not Sheep Brotherhood Council`;

    const TERMS_BODY = `# Lions Not Sheep Brotherhood — Terms of Use

By creating an account or using the Lions Not Sheep Brotherhood app, you agree to these Terms of Use. If you do not agree, do not use the service.

These Terms contain a mandatory arbitration clause and a class-action waiver. Read them carefully. Members must be 18 years or older to create an account. We have zero tolerance for objectionable content, harassment, hate speech, threats, sexual content, content that exploits minors, intellectual-property violations, or content that promotes self-harm. Violations result in content removal, account suspension, or permanent ban without refund.

Subscriptions renew automatically until canceled. Web subscriptions are processed by Stripe; mobile in-app subscriptions are processed by Apple or Google under their refund policies. Outside of those platform policies, all payments to Lions Not Sheep are non-refundable.

Account deletion is available from Settings → Safety & Account at any time. After a 7-day grace period your personal data is deleted; financial and moderation records are retained as required by law.

Any dispute is resolved by binding individual arbitration administered by the American Arbitration Association in Salt Lake County, Utah. You and Lions Not Sheep agree disputes will be brought only in an individual capacity, not as a plaintiff or class member in any class, consolidated, or representative action. You may opt out of arbitration within 30 days of first accepting these Terms by emailing support@lionsnotsheepden.com.

These Terms are governed by the laws of the State of Utah. Questions: support@lionsnotsheepden.com.`;

    const PRIVACY_BODY = `# Lions Not Sheep Brotherhood — Privacy Policy

Lions Not Sheep, LLC operates the Lions Not Sheep Brotherhood mobile and web app. By creating an account or using the Service, you agree to this Policy.

We collect what we need to run the brotherhood: account info, content you create, payment metadata (Stripe handles your card), push notification tokens (when allowed), camera/microphone/photo access (only when you explicitly use a feature), approximate location (only if you opt in to the member map), live streaming data (via 100ms), and device/diagnostic info. We do not use third-party advertising trackers and we do not sell your data.

We share with Stripe, Apple App Store / Google Play, SendGrid, 100ms, and our hosting/database providers solely to operate the Service, plus law enforcement when required by valid legal process. Your public profile and the content you choose to post are visible to other members; reports are visible to moderators only.

You can edit your profile, block any member, hide any content, report any post or message, manage notifications, and request deletion of your account from Settings → Safety & Account, or email support@lionsnotsheepden.com. Account deletion happens 7 days after request; until then you can cancel by signing back in. The Service is for adults 18 and older.

We retain account data while your account is active and for up to 7 days after a deletion request. Financial records, moderation history, and records required by law are retained for the period required by law.

Contact: Lions Not Sheep, LLC · 228 W 12300 S Unit 108 · Draper, UT 84020 · United States · support@lionsnotsheepden.com.`;

    const SEEDS = [
      { kind: "coc", body: COC_BODY },
      { kind: "terms", body: TERMS_BODY },
      { kind: "privacy", body: PRIVACY_BODY },
    ] as const;
    const DEFAULT_VERSION = "1.0";

    for (const seed of SEEDS) {
      const [current] = await db
        .select({ id: legalDocumentVersions.id, version: legalDocumentVersions.version })
        .from(legalDocumentVersions)
        .where(
          and(
            eq(legalDocumentVersions.kind, seed.kind),
            eq(legalDocumentVersions.isCurrent, 1),
          ),
        )
        .limit(1);
      if (current) continue;

      // INSERT … ON CONFLICT (kind, version) DO UPDATE keeps this both
      // seed-safe (fresh DB) and self-healing (a stale row gets
      // promoted to current rather than producing a unique-constraint
      // failure).
      await db.execute(sql`
        INSERT INTO legal_document_versions (kind, version, body, is_current)
        VALUES (${seed.kind}, ${DEFAULT_VERSION}, ${seed.body}, 1)
        ON CONFLICT (kind, version) DO UPDATE
          SET is_current = 1
      `);
      logger.info(
        { kind: seed.kind, version: DEFAULT_VERSION },
        "Legal document auto-seeded (no current version was present)",
      );
    }
  } catch (err) {
    logger.warn({ err }, "Legal documents seed skipped (table may not exist yet)");
  }
}

/**
 * Production safety net for `user_profiles.onboarding_completed_at`.
 *
 * The canonical one-time backfill lives in migration 007. This function
 * is a belt-and-braces guard for environments where the migration was
 * skipped (e.g. dev DBs bootstrapped via `db push`).
 *
 * Idempotency is enforced with a sentinel row in `system_flags`. The
 * migration writes the flag at deploy time; if for any reason the
 * migration was skipped, this function does the backfill ONCE and
 * writes the flag itself. After that, every subsequent boot is a true
 * no-op — even on a greenfield DB where users signed up before any of
 * them completed onboarding (the previous "any non-null exists" gate
 * would have incorrectly stamped those mid-onboarding rows).
 */
async function ensureOnboardingBackfilled(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { sql } = await import("drizzle-orm");

    // Self-heal the sentinel table in case `db push` was used and the
    // migration that created it was never executed.
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS system_flags (
        key text PRIMARY KEY,
        value text,
        set_at timestamp NOT NULL DEFAULT NOW()
      )
    `);

    const existing = await db.execute(sql`
      SELECT 1 FROM system_flags WHERE key = 'onboarding_backfill_done' LIMIT 1
    `);
    const alreadyDone = ((existing as { rows?: unknown[] }).rows ?? []).length > 0;
    if (alreadyDone) return;

    const result = await db.execute(sql`
      UPDATE user_profiles
      SET onboarding_completed_at = NOW()
      WHERE onboarding_completed_at IS NULL
    `);

    // Write the sentinel before logging so a partial run is still
    // marked done (we'd rather miss a small backfill window than loop
    // forever stamping new signups).
    await db.execute(sql`
      INSERT INTO system_flags (key, value)
      VALUES ('onboarding_backfill_done', 'safety-net')
      ON CONFLICT (key) DO NOTHING
    `);

    const rowCount = (result as { rowCount?: number }).rowCount ?? 0;
    if (rowCount > 0) {
      logger.info({ rowCount }, "Onboarding safety-net backfill stamped legacy profile rows");
    }
  } catch (err) {
    logger.warn({ err }, "Onboarding backfill skipped (column may not exist yet)");
  }
}

/**
 * Production safety net for `users.signup_status` (Task #259).
 *
 * The canonical migration lives in 008_add_signup_status.sql. This
 * mirrors the ALTER + backfill so dev DBs bootstrapped via
 * `drizzle-kit push` (or any environment where the migration was
 * skipped) still get the column with the correct default and don't
 * lock existing members out of the app on first boot of the gate.
 *
 * Idempotent: ADD COLUMN IF NOT EXISTS + UPDATE WHERE IS NULL/empty.
 */
async function ensureSignupStatusColumn(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS signup_status text NOT NULL DEFAULT 'active'
    `);
    const result = await db.execute(sql`
      UPDATE users
      SET signup_status = 'active'
      WHERE signup_status IS NULL OR signup_status = ''
    `);
    const rowCount = (result as { rowCount?: number }).rowCount ?? 0;
    if (rowCount > 0) {
      logger.info(
        { rowCount },
        "Signup-status safety-net backfill stamped legacy user rows as 'active'",
      );
    }
  } catch (err) {
    logger.warn({ err }, "Signup-status column ensure skipped");
  }
}

/**
 * Idempotent safety net for the three legal-acceptance columns on
 * `pending_checkouts`. Mirrors `ensureSignupStatusColumn` so dev DBs
 * bootstrapped via `drizzle-kit push` still get the columns on first
 * boot.
 */
async function ensurePendingCheckoutAcceptanceColumns(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`
      ALTER TABLE pending_checkouts
        ADD COLUMN IF NOT EXISTS accepted_coc_version text,
        ADD COLUMN IF NOT EXISTS accepted_terms_version text,
        ADD COLUMN IF NOT EXISTS accepted_privacy_version text
    `);
  } catch (err) {
    logger.warn({ err }, "pending_checkouts acceptance columns ensure skipped");
  }
}

async function backfillTopicSortOrder(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC) AS rn
        FROM topics
        WHERE sort_order = 0
      )
      UPDATE topics t
      SET sort_order = ranked.rn
      FROM ranked
      WHERE t.id = ranked.id
    `);
  } catch (err) {
    logger.warn({ err }, "Topic sortOrder backfill skipped");
  }
}

/**
 * Startup reconciliation: ensure the users.role column and the
 * userRoleAssignments table always agree on who is an admin.
 *
 * The users.role column is the source of truth for access control.
 * The badge system must mirror it in both directions:
 *
 * Direction A — badge → role (badge holder missing the role):
 *   Users with an active admin-type badge but users.role = "member" are
 *   promoted to admin.
 *
 * Direction B — role → badge (admin user missing the badge):
 *   Users with users.role = "admin" but no active admin-type badge
 *   assignment are given one (using the first active admin-type role).
 *   This keeps the Roles panel consistent with the Promote/Demote button.
 *   If no admin-type role exists in the system yet, this direction is skipped.
 *
 * Runs at every boot and is a no-op once both layers are in sync.
 */
async function syncAdminRoleBadges(logger: any) {
  try {
    const { db } = await import("@workspace/db");
    const { users, memberRoles, userRoleAssignments } = await import("@workspace/db/schema");
    const { eq, and, inArray, notInArray, ne } = await import("drizzle-orm");

    const adminRoles = await db
      .select({ id: memberRoles.id })
      .from(memberRoles)
      .where(and(eq(memberRoles.type, "admin"), eq(memberRoles.isActive, true)));

    if (adminRoles.length === 0) {
      // No admin-type role exists — nothing to sync.
      return;
    }

    const adminRoleIds = adminRoles.map((r) => r.id);
    const canonicalAdminRoleId = adminRoleIds[0];

    // All user IDs that currently hold an active admin-type badge assignment.
    const activeAdminAssignments = await db
      .select({ userId: userRoleAssignments.userId })
      .from(userRoleAssignments)
      .where(and(
        inArray(userRoleAssignments.roleId, adminRoleIds),
        eq(userRoleAssignments.isActive, true),
      ));

    const badgeHolderIds = [...new Set(activeAdminAssignments.map((a) => a.userId))];

    // Direction A: badge holders whose users.role is still "member" → promote.
    if (badgeHolderIds.length > 0) {
      const promoted = await db
        .update(users)
        .set({ role: "admin" })
        .where(and(
          inArray(users.id, badgeHolderIds),
          ne(users.role, "admin"),
        ))
        .returning({ id: users.id });

      if (promoted.length > 0) {
        logger.info(
          { count: promoted.length, userIds: promoted.map((u) => u.id) },
          "syncAdminRoleBadges: promoted users to admin to match badge assignment",
        );
      }
    }

    // Direction B: users with role="admin" but no active admin-type badge → add badge.
    const adminUserQuery = db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, "admin"));

    const adminUsers = badgeHolderIds.length > 0
      ? await db.select({ id: users.id }).from(users).where(and(
          eq(users.role, "admin"),
          notInArray(users.id, badgeHolderIds),
        ))
      : await adminUserQuery;

    for (const adminUser of adminUsers) {
      const [existing] = await db
        .select({ id: userRoleAssignments.id, isActive: userRoleAssignments.isActive })
        .from(userRoleAssignments)
        .where(and(
          eq(userRoleAssignments.userId, adminUser.id),
          eq(userRoleAssignments.roleId, canonicalAdminRoleId),
        ))
        .limit(1);

      if (existing) {
        if (!existing.isActive) {
          await db
            .update(userRoleAssignments)
            .set({ isActive: true, assignedBy: "system" })
            .where(eq(userRoleAssignments.id, existing.id));
        }
      } else {
        await db.insert(userRoleAssignments).values({
          userId: adminUser.id,
          roleId: canonicalAdminRoleId,
          assignedBy: "system",
        });
      }
    }

    if (adminUsers.length > 0) {
      logger.info(
        { count: adminUsers.length, userIds: adminUsers.map((u) => u.id) },
        "syncAdminRoleBadges: assigned admin badge to users with admin role but missing badge",
      );
    }
  } catch (err) {
    logger.warn({ err }, "syncAdminRoleBadges skipped");
  }
}

async function main() {
  const http = await import("http");
  const { WebSocket } = await import("ws");
  const { default: app } = await import("./app");
  const { logger } = await import("./lib/logger");
  const { setupWebSocket } = await import("./ws");
  const { pool } = await import("@workspace/db");

  const SHUTDOWN_TIMEOUT_MS = 5_000;

  const rawPort = process.env["PORT"];

  if (!rawPort) {
    throw new Error(
      "PORT environment variable is required but was not provided.",
    );
  }

  const port = Number(rawPort);

  if (Number.isNaN(port) || port <= 0) {
    throw new Error(`Invalid PORT value: "${rawPort}"`);
  }

  const server = http.createServer(app);
  const wss = setupWebSocket(server);

  // Declare stop-job handles at outer scope so graceful shutdown can reach them.
  let stopStreamReaper: (() => void) = () => {};
  let stopHardDeleteSweep: (() => void) = () => {};
  let stopCommentCountReconcile: (() => void) = () => {};
  let stopPendingPaymentSweep: (() => void) = () => {};

  // Listen immediately so the workflow port-detection succeeds.
  // Startup/backfill tasks run in the background after the port is open.
  await new Promise<void>((resolve) => {
    server.listen(port, () => {
      logger.info({ port }, "Server listening");
      resolve();
    });
  });

  // Run startup tasks in the background — non-blocking after port is open.
  (async () => {
    await ensureAdminUser(logger);
    await ensureLegalDocumentsSeeded(logger);
    await ensureOnboardingBackfilled(logger);
    await ensureSignupStatusColumn(logger);
    await ensurePendingCheckoutAcceptanceColumns(logger);
    await backfillTopicSortOrder(logger);
    await ensureStreamSearchVectorObjects(logger);
    await syncAdminRoleBadges(logger);

    try {
      const { fixOrphanRecordingSession } = await import("./routes/streaming");
      await fixOrphanRecordingSession();
    } catch (err) {
      logger.warn({ err }, "fixOrphanRecordingSession skipped");
    }

    try {
      const { ensureContentFilterReady } = await import("./lib/content-filter");
      await ensureContentFilterReady();
      logger.info("Content filter word list loaded from database");
    } catch (err) {
      logger.warn(
        { err },
        "Content filter DB load failed; falling back to bundled JSON seed (filtering remains active)",
      );
    }

    const streamReaper = await import("./jobs/stream-reaper");
    streamReaper.startStreamReaper();
    stopStreamReaper = streamReaper.stopStreamReaper;

    const hardDelete = await import("./jobs/hard-delete-sweep");
    hardDelete.startHardDeleteSweep(logger);
    stopHardDeleteSweep = hardDelete.stopHardDeleteSweep;

    const commentCount = await import("./jobs/comment-count-reconcile");
    commentCount.startCommentCountReconcile(logger);
    stopCommentCountReconcile = commentCount.stopCommentCountReconcile;

    const pendingPayment = await import("./jobs/pending-payment-sweep");
    pendingPayment.startPendingPaymentSweep(logger);
    stopPendingPaymentSweep = pendingPayment.stopPendingPaymentSweep;

    const { markStartupComplete } = await import("./routes/health");
    markStartupComplete();
    logger.info("All background startup tasks complete — server is fully ready");
  })().catch((err) => {
    logger.error({ err }, "Fatal error during background startup tasks");
  });

  let isShuttingDown = false;

  async function gracefulShutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.info({ signal }, "Shutdown signal received, starting graceful shutdown");

    // In development, exit immediately so the port is freed before the next
    // process starts (avoids EADDRINUSE on hot-reload restarts).
    if (process.env.NODE_ENV !== "production") {
      logger.info("Development mode: fast exit to free port immediately");
      process.exit(0);
    }

    const forceExitTimer = setTimeout(() => {
      logger.error("Graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    try {
      stopStreamReaper();
      stopHardDeleteSweep();
      stopCommentCountReconcile();
      stopPendingPaymentSweep();

      const httpClosePromise = new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      server.closeAllConnections();
      logger.info("HTTP server stopped accepting new connections");

      for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.close(1001, "Server shutting down");
        }
      }

      const wsClosePromise = new Promise<void>((resolve, reject) => {
        wss.close((err) => (err ? reject(err) : resolve()));
      });

      await Promise.all([httpClosePromise, wsClosePromise]);
      logger.info("HTTP server and WebSocket server closed");

      await pool.end();
      logger.info("Database pool drained");

      clearTimeout(forceExitTimer);
      logger.info("Graceful shutdown complete");
      process.exit(0);
    } catch (err) {
      clearTimeout(forceExitTimer);
      logger.error({ err }, "Error during graceful shutdown");
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("SIGHUP", () => gracefulShutdown("SIGHUP"));
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
