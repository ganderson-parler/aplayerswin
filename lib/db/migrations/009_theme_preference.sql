ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS theme_preference text NOT NULL DEFAULT 'system';
