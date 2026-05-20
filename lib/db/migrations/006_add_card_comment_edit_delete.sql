-- Task #214: comment author edit (15-min window) + author/admin
-- soft-delete on feed comments. Non-destructive: three nullable columns
-- and a SET NULL FK so removing a deleting user does not cascade-delete
-- moderation history.

ALTER TABLE "card_comments" ADD COLUMN IF NOT EXISTS "updated_at" timestamp;
ALTER TABLE "card_comments" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp;
ALTER TABLE "card_comments" ADD COLUMN IF NOT EXISTS "deleted_by" integer;

DO $$ BEGIN
  ALTER TABLE "card_comments"
    ADD CONSTRAINT "card_comments_deleted_by_users_id_fk"
    FOREIGN KEY ("deleted_by") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Speeds up the common "show non-deleted comments first / count active"
-- queries. Partial index keeps the index small.
CREATE INDEX IF NOT EXISTS "card_comments_card_active_idx"
  ON "card_comments" ("card_id")
  WHERE "deleted_at" IS NULL;
