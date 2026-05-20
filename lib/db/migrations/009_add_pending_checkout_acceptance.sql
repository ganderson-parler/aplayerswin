-- Persist the legal-document versions a user agreed to during the
-- web Stripe checkout, so provisionUserFromPendingCheckout can record
-- legal_document_acceptances rows and the post-login CoC gate clears.
--
-- Mirrored at runtime by ensurePendingCheckoutAcceptanceColumns in
-- api-server/src/index.ts so dev DBs bootstrapped via drizzle-kit push
-- pick the columns up on first boot.

ALTER TABLE pending_checkouts
  ADD COLUMN IF NOT EXISTS accepted_coc_version text;

ALTER TABLE pending_checkouts
  ADD COLUMN IF NOT EXISTS accepted_terms_version text;

ALTER TABLE pending_checkouts
  ADD COLUMN IF NOT EXISTS accepted_privacy_version text;
