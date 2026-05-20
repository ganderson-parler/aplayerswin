import { db } from "./index";
import { sql } from "drizzle-orm";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function runMigrations() {
  const migrationsDir = path.join(__dirname, "..", "migrations");

  if (!fs.existsSync(migrationsDir)) {
    console.log("No migrations directory found. Skipping.");
    process.exit(0);
  }

  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith(".sql"))
    .sort();

  if (files.length === 0) {
    console.log("No migration files found.");
    process.exit(0);
  }

  console.log(`Found ${files.length} migration(s) to run.`);

  for (const file of files) {
    const filePath = path.join(migrationsDir, file);
    const sqlContent = fs.readFileSync(filePath, "utf-8").trim();
    if (!sqlContent) continue;

    console.log(`Running migration: ${file}`);
    await db.execute(sql.raw(sqlContent));
    console.log(`  Done: ${file}`);
  }

  console.log("All migrations applied.");
  process.exit(0);
}

runMigrations().catch((e) => {
  console.error("Migration failed:", e);
  process.exit(1);
});
