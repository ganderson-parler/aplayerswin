/**
 * LNS Den — Member Migration Script
 *
 * Imports legacy Den members from a combined Stripe CSV export into the
 * platform's PostgreSQL database. Price-aware: maps the price column to the
 * correct grandfathered plan ID automatically.
 *
 * Usage:
 *   DATABASE_URL="postgresql://..." \
 *   pnpm --filter @workspace/scripts run import-members -- \
 *     --csv=LNS_Den_Members.csv [--dry-run] [--limit=N]
 *
 * CSV path is relative to the scripts/ directory.
 * Dry-run reads the CSV + DB and prints a preview — writes nothing, sends no emails.
 */

import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, users, userProfiles, passwordResetTokens, userSubscriptions } from "@workspace/db";
import { eq } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const APP_URL = process.env.APP_URL ?? "https://den.lionsnotsheepden.com";
const EMAIL_FROM = process.env.EMAIL_FROM ?? "Lions Den <support@lionsnotsheepden.com>";
const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY;
const EMAIL_DELAY_MS = Number(process.env.EMAIL_DELAY_MS ?? "300");

// Price in cents → { planId, planName }
const PRICE_TO_PLAN: Record<number, { planId: number; planName: string }> = {
  29700: { planId: 1, planName: "The Lions Den" },   // $297 legacy price
  29900: { planId: 1, planName: "The Lions Den" },   // $299 current price
  14700: { planId: 2, planName: "Grandfather 147" },
   9700: { planId: 3, planName: "Grandfather 97" },
   4700: { planId: 4, planName: "Grandfather 47" },
};

// Token lifetime for the "Set My Password" link sent in the welcome email.
const TOKEN_TTL_DAYS = 7;

// ---------------------------------------------------------------------------
// CSV column indices (0-based, Stripe export format)
// ---------------------------------------------------------------------------

const COL_NAME          = 0;
const COL_EMAIL         = 1;
const COL_STRIPE_CUS    = 2;
const COL_STRIPE_SUB    = 3;
const COL_PRICE_AMOUNT  = 7;

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

interface Args {
  csvPath: string;
  dryRun: boolean;
  limit: number;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  let csvFile = "";
  let dryRun = false;
  let limit = Infinity;

  for (const arg of argv) {
    if (arg.startsWith("--csv=")) csvFile = arg.slice("--csv=".length);
    else if (arg === "--dry-run") dryRun = true;
    else if (arg.startsWith("--limit=")) limit = parseInt(arg.slice("--limit=".length), 10);
  }

  if (!csvFile) {
    console.error("Error: --csv=<filename> is required");
    console.error("Example: pnpm --filter @workspace/scripts run import-members -- --csv=LNS_Den_Members.csv");
    process.exit(1);
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const scriptsRoot = path.resolve(scriptDir, "..");
  const csvPath = path.resolve(scriptsRoot, csvFile);

  if (!fs.existsSync(csvPath)) {
    console.error(`Error: CSV file not found at ${csvPath}`);
    console.error("Note: path is relative to the scripts/ directory");
    process.exit(1);
  }

  return { csvPath, dryRun, limit };
}

// ---------------------------------------------------------------------------
// CSV parsing — minimal RFC 4180 parser (handles quoted fields with commas)
// ---------------------------------------------------------------------------

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        fields.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
  }
  fields.push(current);
  return fields;
}

function parseCsv(filePath: string): string[][] {
  const raw = fs.readFileSync(filePath, "utf-8")
    .replace(/^\uFEFF/, "")   // strip BOM (Excel exports often include it)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const lines = raw.split("\n").filter((l) => l.trim() !== "");
  return lines.map(parseCsvLine);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parsePrice(raw: string): number {
  // "$147.00" → 14700
  return Math.round(parseFloat(raw.replace(/[^0-9.]/g, "")) * 100);
}

function resolveName(
  rawName: string,
  email: string
): { firstName: string; lastName: string } {
  const name = rawName.trim();
  // Treat blank or name-equals-email as empty
  const effective = name === "" || name.toLowerCase() === email.toLowerCase() ? "" : name;

  if (effective === "") {
    // Fall back to the email prefix: "banderson0225@gmail.com" → "banderson0225"
    const prefix = email.split("@")[0];
    return { firstName: prefix, lastName: "" };
  }

  const parts = effective.split(/\s+/);
  const firstName = parts[0];
  const lastName = parts.slice(1).join(" ");
  return { firstName, lastName };
}

function generateToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString("hex");
  const hash = crypto.createHash("sha256").update(raw).digest("hex");
  return { raw, hash };
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

// ---------------------------------------------------------------------------
// Row parsing — produces validated rows or explicit per-row failures
// ---------------------------------------------------------------------------

interface ParsedRow {
  email: string;
  firstName: string;
  lastName: string;
  price: string;
  priceCents: number;
  planId: number;
  planName: string;
  stripeCus: string;
  stripeSub: string;
}

type RowState =
  | { valid: true; data: ParsedRow }
  | { valid: false; email: string; price: string; stripeCus: string; stripeSub: string; error: string };

function parseRow(row: string[], rowNum: number): RowState {
  const email = row[COL_EMAIL]?.trim() ?? "";
  const rawName = row[COL_NAME]?.trim() ?? "";
  const stripeCus = row[COL_STRIPE_CUS]?.trim() ?? "";
  const stripeSub = row[COL_STRIPE_SUB]?.trim() ?? "";
  const rawPrice = row[COL_PRICE_AMOUNT]?.trim() ?? "";

  if (!email) {
    return {
      valid: false,
      email: `(row ${rowNum} — no email)`,
      price: rawPrice,
      stripeCus,
      stripeSub,
      error: `Row ${rowNum}: missing email`,
    };
  }

  if (!stripeCus || !stripeSub) {
    return {
      valid: false,
      email,
      price: rawPrice,
      stripeCus,
      stripeSub,
      error: `Row ${rowNum} (${email}): missing Stripe customer or subscription ID`,
    };
  }

  const priceCents = parsePrice(rawPrice);
  const plan = PRICE_TO_PLAN[priceCents];

  if (!plan) {
    return {
      valid: false,
      email,
      price: rawPrice,
      stripeCus,
      stripeSub,
      error: `Row ${rowNum} (${email}): unrecognized price "${rawPrice}" (${priceCents} cents) — not in PRICE_TO_PLAN map`,
    };
  }

  const { firstName, lastName } = resolveName(rawName, email);

  return {
    valid: true,
    data: {
      email,
      firstName,
      lastName,
      price: rawPrice,
      priceCents,
      planId: plan.planId,
      planName: plan.planName,
      stripeCus,
      stripeSub,
    },
  };
}

// ---------------------------------------------------------------------------
// Email (self-contained — does not import from api-server)
// ---------------------------------------------------------------------------

function emailLayout(body: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Your Lions Den account is ready</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
          <tr>
            <td style="background:linear-gradient(135deg,#1a1a1a 0%,#2a1f0a 100%);padding:32px 40px;text-align:center;">
              <h1 style="margin:0;color:#c9a961;font-size:24px;font-weight:700;letter-spacing:2px;">LIONS DEN</h1>
              <p style="margin:4px 0 0;color:#94a3b8;font-size:11px;letter-spacing:3px;text-transform:uppercase;">LIONS NOT SHEEP</p>
            </td>
          </tr>
          <tr>
            <td style="padding:40px;">
              ${body}
            </td>
          </tr>
          <tr>
            <td style="padding:24px 40px;background:#fafafa;border-top:1px solid #e4e4e7;text-align:center;">
              <p style="margin:0;color:#a1a1aa;font-size:12px;">Lions Den &bull; Lions Not Sheep</p>
              <p style="margin:4px 0 0;color:#a1a1aa;font-size:12px;">Questions? Contact <a href="mailto:support@lionsnotsheepden.com" style="color:#c9a961;">support@lionsnotsheepden.com</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendWelcomeEmail(
  to: string,
  firstName: string,
  resetLink: string,
): Promise<boolean> {
  if (!SENDGRID_API_KEY) {
    console.log(`  [email] SENDGRID_API_KEY not set — skipping email to ${to}`);
    return false;
  }

  const fromParsed = (() => {
    const m = EMAIL_FROM.match(/^(.+?)\s*<(.+?)>$/);
    if (m) return { name: m[1].trim(), email: m[2].trim() };
    return { email: EMAIL_FROM };
  })();

  const html = emailLayout(`
    <h2 style="margin:0 0 16px;color:#1a1a1a;font-size:22px;">Welcome to the Den, ${firstName}!</h2>
    <p style="margin:0 0 16px;color:#3f3f46;font-size:16px;line-height:1.6;">
      You're a valued member of Lions Not Sheep, and we've just built a new home for the Den community.
      Your existing membership carries over — same access, same brotherhood, all in one place.
    </p>
    <p style="margin:0 0 24px;color:#3f3f46;font-size:16px;line-height:1.6;">
      Click the button below to set your password and activate your account. Your link is good for
      <strong>${TOKEN_TTL_DAYS} days</strong>.
    </p>
    <div style="text-align:center;margin:32px 0;">
      <a href="${resetLink}"
         style="display:inline-block;background:#c9a961;color:#1a1a1a;padding:16px 36px;border-radius:8px;
                text-decoration:none;font-weight:700;font-size:16px;letter-spacing:0.5px;">
        Set My Password
      </a>
    </div>
    <p style="margin:0 0 24px;color:#71717a;font-size:14px;line-height:1.5;">
      If the button doesn't work, copy and paste this URL into your browser:<br/>
      <a href="${resetLink}" style="color:#c9a961;word-break:break-all;">${resetLink}</a>
    </p>
    <hr style="border:none;border-top:1px solid #e4e4e7;margin:24px 0;"/>
    <p style="margin:0 0 8px;color:#3f3f46;font-size:14px;font-weight:600;">Next steps</p>
    <ol style="margin:0;padding-left:20px;color:#3f3f46;font-size:14px;line-height:1.8;">
      <li>Set your password using the button above</li>
      <li>Download the <strong>Lions Den</strong> app from the App Store</li>
      <li>Sign in and explore the community — your membership is already active</li>
    </ol>
  `);

  try {
    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SENDGRID_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: fromParsed,
        subject: "Your Lions Den account is ready",
        content: [{ type: "text/html", value: html }],
      }),
    });

    if (res.status === 202 || res.status === 200) {
      return true;
    }

    const body = await res.text();
    console.error(`  [email] SendGrid error ${res.status} for ${to}: ${body}`);
    return false;
  } catch (err) {
    console.error(`  [email] Send failed for ${to}:`, err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

type Outcome = "created" | "skipped" | "failed" | "dry-run";

interface RowResult {
  email: string;
  planId: number | null;
  planName: string | null;
  price: string;
  stripeCustomerId: string;
  stripeSubscriptionId: string;
  outcome: Outcome;
  userId: number | null;
  emailSent: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { csvPath, dryRun, limit } = parseArgs();

  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("  LNS Den — Member Migration Script");
  console.log(`  Mode: ${dryRun ? "DRY RUN (no writes)" : "LIVE"}`);
  if (isFinite(limit)) console.log(`  Limit: ${limit} rows`);
  console.log(`  CSV: ${csvPath}`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  // ── Parse CSV ────────────────────────────────────────────────────────────
  const allRows = parseCsv(csvPath);
  if (allRows.length === 0) {
    console.error("CSV is empty");
    process.exit(1);
  }

  const dataRows = allRows.slice(1); // skip header
  console.log(`CSV rows (excl. header): ${dataRows.length}`);

  // ── Parse and validate every row — failures are explicit, not silently dropped
  const rowStates: RowState[] = dataRows.map((row, i) => parseRow(row, i + 2));

  const validCount = rowStates.filter((r) => r.valid).length;
  const invalidCount = rowStates.length - validCount;

  if (invalidCount > 0) {
    console.warn(`\n⚠️  ${invalidCount} row(s) have validation errors:`);
    for (const s of rowStates) {
      if (!s.valid) console.warn(`  ✗ ${s.error}`);
    }
    console.log();
  }

  // ── Preview table ─────────────────────────────────────────────────────────
  const applyLimit = isFinite(limit) ? limit : rowStates.length;
  const toProcess = rowStates.slice(0, applyLimit);
  const validToProcess = toProcess.filter((r) => r.valid).length;

  console.log(`Will process: ${toProcess.length} rows (${validToProcess} valid, ${toProcess.length - validToProcess} will fail)\n`);

  console.log(
    "  #".padEnd(5) +
    "Email".padEnd(38) +
    "Name".padEnd(20) +
    "Price".padEnd(8) +
    "Plan"
  );
  console.log("  " + "─".repeat(82));

  for (let i = 0; i < toProcess.length; i++) {
    const s = toProcess[i];
    if (s.valid) {
      const d = s.data;
      const displayName = d.lastName ? `${d.firstName} ${d.lastName}` : d.firstName;
      console.log(
        `  ${String(i + 1).padEnd(4)}${d.email.padEnd(38)}${displayName.padEnd(20)}${d.price.padEnd(8)}${d.planName} (id=${d.planId})`
      );
    } else {
      console.log(
        `  ${String(i + 1).padEnd(4)}${s.email.padEnd(38)}${"—".padEnd(20)}${s.price.padEnd(8)}ERROR: ${s.error}`
      );
    }
  }
  console.log();

  if (dryRun) {
    console.log("Dry run complete — no writes performed.\n");
    process.exit(0);
  }

  // ── Live run ─────────────────────────────────────────────────────────────
  const results: RowResult[] = [];
  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < toProcess.length; i++) {
    const s = toProcess[i];

    // Validation failures: record immediately without touching the DB
    if (!s.valid) {
      console.log(`[${i + 1}/${toProcess.length}] FAILED (validation): ${s.error}`);
      results.push({
        email: s.email,
        planId: null,
        planName: null,
        price: s.price,
        stripeCustomerId: s.stripeCus,
        stripeSubscriptionId: s.stripeSub,
        outcome: "failed",
        userId: null,
        emailSent: false,
        error: s.error,
      });
      failed++;
      continue;
    }

    const p = s.data;
    console.log(`[${i + 1}/${toProcess.length}] ${p.email} (${p.planName} @ ${p.price})`);

    const result: RowResult = {
      email: p.email,
      planId: p.planId,
      planName: p.planName,
      price: p.price,
      stripeCustomerId: p.stripeCus,
      stripeSubscriptionId: p.stripeSub,
      outcome: "failed",
      userId: null,
      emailSent: false,
    };

    try {
      // 1. Skip if already exists (idempotent)
      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, p.email))
        .limit(1);

      if (existing.length > 0) {
        console.log(`  → skipped (email already exists, userId=${existing[0].id})`);
        result.outcome = "skipped";
        result.userId = existing[0].id;
        results.push(result);
        skipped++;
        continue;
      }

      // 2–5. Create user + profile + subscription + token atomically.
      //      If any insert fails, the transaction rolls back and the row stays
      //      completely absent — rerun will process it cleanly.
      const tempPassword = crypto.randomBytes(16).toString("hex");
      const passwordHash = await bcrypt.hash(tempPassword, 10);
      const { raw: rawToken, hash: tokenHash } = generateToken();
      const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

      let newUserId: number;

      await db.transaction(async (tx) => {
        const [newUser] = await tx
          .insert(users)
          .values({
            email: p.email,
            passwordHash,
            firstName: p.firstName,
            lastName: p.lastName || null,
            role: "member",
            isActive: true,
            emailVerified: true,
            complimentaryAccess: true,
            mustChangePassword: true,
            signupStatus: "active",
          })
          .returning({ id: users.id });

        newUserId = newUser.id;

        await tx.insert(userProfiles).values({ userId: newUserId });

        await tx.insert(userSubscriptions).values({
          userId: newUserId,
          planId: p.planId,
          source: "stripe",
          status: "active",
          billingInterval: "month",
          stripeCustomerId: p.stripeCus,
          stripeSubscriptionId: p.stripeSub,
        });

        await tx.insert(passwordResetTokens).values({
          userId: newUserId,
          tokenHash,
          expiresAt,
        });
      });

      result.userId = newUserId!;
      console.log(`  → created user id=${newUserId!} (${p.firstName}${p.lastName ? ` ${p.lastName}` : ""})`);

      // 6. Send welcome email (outside transaction — partial failure here is
      //    acceptable; token is in DB and admin can resend via admin panel)
      const resetLink = `${APP_URL}/auth/reset-password?token=${rawToken}`;
      result.emailSent = await sendWelcomeEmail(p.email, p.firstName, resetLink);
      console.log(`  → email ${result.emailSent ? "sent ✓" : "skipped (no SENDGRID_API_KEY)"}`);

      result.outcome = "created";
      created++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  → FAILED: ${msg}`);
      result.outcome = "failed";
      result.error = msg;
      failed++;
    }

    results.push(result);

    if (i < toProcess.length - 1 && EMAIL_DELAY_MS > 0) {
      await sleep(EMAIL_DELAY_MS);
    }
  }

  // ── Write results log ─────────────────────────────────────────────────────
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const logPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    `import-members-results-${ts}.json`
  );
  fs.writeFileSync(logPath, JSON.stringify(results, null, 2));

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log(`  Created : ${created}`);
  console.log(`  Skipped : ${skipped} (already existed)`);
  console.log(`  Failed  : ${failed}`);
  console.log(`  Log     : ${logPath}`);
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  // Exit 1 if ANY row failed — including validation failures
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
