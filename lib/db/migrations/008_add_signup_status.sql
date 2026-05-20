-- Task #259: hard subscription gate + pending_payment lifecycle.
--
-- Adds users.signup_status. New rows from the public signup form are
-- inserted as 'pending_payment' and flipped to 'active' on the first
-- successful payment (Stripe / Apple IAP / Google IAP) or when an admin
-- grants complimentary access. Admin-created accounts default to
-- 'active'. A daily sweep deletes pending_payment users older than 7
-- days that never paid.
--
-- ALL pre-existing rows are backfilled to 'active' so the gate doesn't
-- lock out current members at deploy time. The column is given a
-- non-null DEFAULT so subsequent inserts that don't specify the value
-- (admin-created members, password resets, etc.) keep working.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS signup_status text NOT NULL DEFAULT 'active';

UPDATE users
  SET signup_status = 'active'
  WHERE signup_status IS NULL OR signup_status = '';
