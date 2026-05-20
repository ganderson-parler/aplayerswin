-- Diagnostics v2: support_reports table for in-app bug submissions.
-- Stores the full diagnostic snapshot JSON plus a 6-char ticket code
-- the user can read out to support.

CREATE TABLE IF NOT EXISTS "support_reports" (
  "id" serial PRIMARY KEY NOT NULL,
  "ticket_code" varchar(12) NOT NULL,
  "support_session_id" text,
  "user_id" integer,
  "snapshot" jsonb NOT NULL,
  "redacted" boolean DEFAULT false NOT NULL,
  "user_note" text,
  "user_agent" text,
  "ip_address" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "support_reports_ticket_code_unique" UNIQUE ("ticket_code")
);

DO $$ BEGIN
  ALTER TABLE "support_reports"
    ADD CONSTRAINT "support_reports_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "support_reports_created_at_idx"
  ON "support_reports" ("created_at");
