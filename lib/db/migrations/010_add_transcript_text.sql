-- Task #273 — add full transcript text storage and fold it into the
-- stream_sessions search vector so Past Streams search matches across
-- title + summary + topics + actions + transcript.
--
-- Idempotent: safe to re-run. The api-server also calls
-- `ensureTranscriptTextColumn()` on boot as a safety net.

ALTER TABLE stream_sessions ADD COLUMN IF NOT EXISTS transcript_text text;

CREATE OR REPLACE FUNCTION stream_sessions_refresh_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector := to_tsvector('english',
    coalesce(NEW.summary_text, '')
    || ' ' || coalesce(array_to_string(NEW.key_topics, ' '), '')
    || ' ' || coalesce(array_to_string(NEW.action_items, ' '), '')
    || ' ' || coalesce(NEW.transcript_text, '')
  );
  RETURN NEW;
END;
$$;

-- Recompute existing rows so legacy recordings become searchable by
-- transcript content the first time the trigger fires for them too.
UPDATE stream_sessions
SET search_vector = to_tsvector('english',
  coalesce(summary_text, '')
  || ' ' || coalesce(array_to_string(key_topics, ' '), '')
  || ' ' || coalesce(array_to_string(action_items, ' '), '')
  || ' ' || coalesce(transcript_text, '')
);
