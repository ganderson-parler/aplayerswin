-- Task #252: new-member onboarding wizard.
--
-- Adds the gate column on user_profiles. Members whose row exists at the
-- moment this migration runs are treated as "already onboarded" and stamped
-- with NOW() in the same transaction so they never see the wizard. Any
-- profile row created AFTER this migration runs starts NULL and is required
-- to complete the wizard (which sets the timestamp via
-- POST /api/users/me/onboarding/complete).
--
-- A `system_flags` row is also written so the runtime safety-net in
-- `ensureOnboardingBackfilled` can detect that the deploy-time backfill
-- has already happened and skip itself for good. Without this marker the
-- safety-net would keep stamping new mid-onboarding signups on an empty
-- greenfield DB after every restart.
--
-- All statements are idempotent so the migration is safe to re-run on a
-- DB where `db push` was used during development.

ALTER TABLE "user_profiles"
  ADD COLUMN IF NOT EXISTS "onboarding_completed_at" timestamp;

UPDATE "user_profiles"
  SET "onboarding_completed_at" = NOW()
  WHERE "onboarding_completed_at" IS NULL;

-- Belt-and-braces for any legacy "orphan" user that exists in `users` but
-- never had a corresponding `user_profiles` row created. Without this
-- backfill the `OnboardingGate` would treat the missing profile as
-- "not yet onboarded" and prompt that legacy member with the wizard.
-- We create the row with onboarding_completed_at = NOW() since they
-- predate the wizard. Defaults handle the other notNull columns
-- (showOnMap defaults to true). Idempotent via ON CONFLICT.
INSERT INTO "user_profiles" ("user_id", "onboarding_completed_at")
SELECT u.id, NOW()
FROM "users" u
LEFT JOIN "user_profiles" p ON p.user_id = u.id
WHERE p.id IS NULL
ON CONFLICT ("user_id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "system_flags" (
  "key" text PRIMARY KEY,
  "value" text,
  "set_at" timestamp NOT NULL DEFAULT NOW()
);

INSERT INTO "system_flags" ("key", "value")
  VALUES ('onboarding_backfill_done', 'migration')
  ON CONFLICT ("key") DO NOTHING;
