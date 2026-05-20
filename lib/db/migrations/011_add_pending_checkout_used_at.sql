ALTER TABLE pending_checkouts ADD COLUMN IF NOT EXISTS used_at timestamp;

-- Backfill: treat all pre-existing completed rows as already consumed so that
-- checkout tokens issued before this migration cannot be replayed after deploy.
UPDATE pending_checkouts
SET used_at = NOW()
WHERE status = 'completed' AND used_at IS NULL;
