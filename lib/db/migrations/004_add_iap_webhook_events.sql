-- Audit log of received Apple/Google IAP webhook events. Used for idempotency
-- (notificationUUID / Pub/Sub messageId) and for the admin health view.
-- Note: This project primarily syncs schema via `drizzle-kit push`. This file
-- exists so any environment using `pnpm --filter @workspace/db run migrate`
-- (run-migrations.ts) also gets the table.
CREATE TABLE IF NOT EXISTS iap_webhook_events (
  id                    SERIAL PRIMARY KEY,
  platform              TEXT NOT NULL,
  event_id              TEXT NOT NULL,
  notification_type     TEXT,
  notification_subtype  TEXT,
  user_id               INTEGER,
  subscription_id       INTEGER,
  applied_status        TEXT,
  error_message         TEXT,
  raw_payload           JSONB,
  received_at           TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS iap_webhook_events_platform_event_id_unique
  ON iap_webhook_events (platform, event_id);

CREATE INDEX IF NOT EXISTS iap_webhook_events_received_at_idx
  ON iap_webhook_events (received_at DESC);

-- Track when an IAP subscription is in billing-retry / grace period.
-- Status stays "active" so plan-gating keeps working; the UI checks this
-- flag to show the renewal-failure recovery banner.
ALTER TABLE user_subscriptions
  ADD COLUMN IF NOT EXISTS in_billing_retry BOOLEAN NOT NULL DEFAULT false;
