-- Create ownership table for private uploaded objects.
--
-- Authorization for GET/HEAD /storage/objects/*path is now derived exclusively
-- from this table. Access is granted only to the registered uploader (owner)
-- and platform admins.
--
-- Objects uploaded before this migration (which have no row here) are NOT
-- accessible through the /storage/objects/* route by non-admins; they remain
-- reachable through short-lived signed object URLs generated server-side by
-- resolveMediaUrl() when the API serves any resource (message, card, profile)
-- that references the object. This fail-closed posture prevents indefinite
-- path-replay attacks while relying on the already-existing signed-URL
-- infrastructure for legitimate recipient access.

CREATE TABLE IF NOT EXISTS private_object_uploads (
  id SERIAL PRIMARY KEY,
  object_path TEXT NOT NULL UNIQUE,
  uploaded_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS private_object_uploads_path_idx ON private_object_uploads(object_path);
CREATE INDEX IF NOT EXISTS private_object_uploads_user_idx ON private_object_uploads(uploaded_by_user_id);
