#!/usr/bin/env node
import pg from "pg";
import bcrypt from "bcrypt";
import readline from "node:readline";
import { Writable } from "node:stream";

const { Client } = pg;

function readPasswordHidden(prompt) {
  return new Promise((resolve) => {
    const muted = new Writable({
      write(chunk, encoding, cb) {
        cb();
      },
    });
    const rl = readline.createInterface({
      input: process.stdin,
      output: muted,
      terminal: true,
    });
    process.stdout.write(prompt);
    rl.question("", (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

const email = (process.argv[2] || "").trim().toLowerCase();
const confirm = process.argv[3] || "";

if (!email || confirm !== "--yes-i-am-sure") {
  console.error("Usage: node reset-admin-password.mjs <email> --yes-i-am-sure");
  console.error("");
  console.error("You will be prompted for the new password at a hidden TTY prompt.");
  console.error("The password is never read from CLI args or env vars to avoid");
  console.error("leaking it to shell history or process listings.");
  console.error("");
  console.error("The script bcrypt-hashes the password (cost 10) and writes it");
  console.error("to password_hash for the user matching LOWER(email).");
  console.error("It refuses to run unless exactly one row matches, and verifies");
  console.error("the hash after writing.");
  process.exit(1);
}

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error("DATABASE_URL is not set in this environment. Aborting.");
  process.exit(1);
}

const newPassword = await readPasswordHidden("New password (hidden): ");

if (!newPassword || newPassword.length < 6) {
  console.error("Password must be at least 6 characters. Aborting.");
  process.exit(1);
}

const client = new Client({ connectionString: dbUrl });
await client.connect();

try {
  const before = await client.query(
    "SELECT id, email, role, is_active, email_verified, two_factor_enabled FROM users WHERE LOWER(email) = $1",
    [email],
  );
  if (before.rowCount !== 1) {
    console.error(`Expected exactly 1 row for ${email}, found ${before.rowCount}. Aborting.`);
    process.exit(1);
  }
  console.log("Matched user (before):", before.rows[0]);

  const hash = await bcrypt.hash(newPassword, 10);

  const result = await client.query(
    "UPDATE users SET password_hash = $1 WHERE LOWER(email) = $2 RETURNING id",
    [hash, email],
  );
  if (result.rowCount !== 1) {
    console.error(`Update affected ${result.rowCount} rows, expected 1. Aborting.`);
    process.exit(1);
  }

  const after = await client.query(
    "SELECT id, email, role, is_active, email_verified, two_factor_enabled, length(password_hash) AS hash_len, password_hash FROM users WHERE LOWER(email) = $1",
    [email],
  );
  const row = after.rows[0];
  const verifyOk = await bcrypt.compare(newPassword, row.password_hash);
  if (!verifyOk) {
    console.error("Post-update bcrypt verification FAILED. The new password does not validate against the stored hash. Aborting without further changes.");
    process.exit(1);
  }
  console.log("After update (verified):", {
    id: row.id,
    email: row.email,
    role: row.role,
    is_active: row.is_active,
    email_verified: row.email_verified,
    two_factor_enabled: row.two_factor_enabled,
    hash_len: row.hash_len,
    bcrypt_verify: true,
  });
  console.log(`Password reset for user id=${row.id}. You can now log in.`);
} finally {
  await client.end();
}
