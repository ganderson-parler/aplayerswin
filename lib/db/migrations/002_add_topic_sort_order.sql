ALTER TABLE topics ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC, id) AS rn
  FROM topics
  WHERE sort_order = 0
)
UPDATE topics t
SET sort_order = ranked.rn
FROM ranked
WHERE t.id = ranked.id;
