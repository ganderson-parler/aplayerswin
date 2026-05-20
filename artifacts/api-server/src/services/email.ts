// SendGrid transactional email service
// Gracefully skips sending when SENDGRID_API_KEY is not configured

import { db } from "@workspace/db";
import { users, userNotifications } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";
import { broadcastToUser } from "../ws";
import { dispatchEvent } from "./webhook-dispatcher";

const SENDGRID_API_KEY = process.env.SENDGRID_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM || "Lions Not Sheep Brotherhood <support@lionsnotsheepden.com>";

export function isEmailConfigured(): boolean {
  return !!SENDGRID_API_KEY;
}

// In-memory health tracking for transactional email sends.
// Reset on process restart; sufficient for surfacing "currently broken"
// signals to admins and a soft hint to members on the forgot-password page.
interface EmailHealthState {
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  lastError: string | null;
  totalAttempts: number;
  totalFailures: number;
  // Tracks the previously-observed healthy state so we can detect transitions
  // (healthy -> failing or failing -> healthy) and alert admins exactly once
  // per flip rather than on every send attempt.
  // null = no signal yet (no alert fired); true/false = last observed state.
  lastObservedHealthy: boolean | null;
  lastAlertAt: Date | null;
}

const healthState: EmailHealthState = {
  lastSuccessAt: null,
  lastFailureAt: null,
  lastError: null,
  totalAttempts: 0,
  totalFailures: 0,
  // Seed the baseline so the very first failure (e.g. immediately after a
  // restart) is treated as a healthy -> failing transition and alerts admins.
  // If SendGrid isn't configured at all there's nothing to flip from, so we
  // start unhealthy in that case (no spurious "configured -> unconfigured"
  // alert at boot).
  lastObservedHealthy: !!SENDGRID_API_KEY,
  lastAlertAt: null,
};

// Minimum interval between any two transition alerts. Acts as a safety net
// against rapid flapping (e.g. SendGrid intermittently 5xx-ing) so admins
// don't get spammed even if the state oscillates.
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

// Pending re-evaluation timer used when a transition is suppressed by the
// cooldown. Ensures we still emit the alert once the cooldown elapses, even
// if no further send attempts occur.
let pendingTransitionTimer: NodeJS.Timeout | null = null;

function computeHealthy(): boolean {
  if (!isEmailConfigured()) return false;
  if (!healthState.lastFailureAt) return true;
  if (!healthState.lastSuccessAt) return false;
  return healthState.lastSuccessAt > healthState.lastFailureAt;
}

function recordSuccess(): void {
  healthState.totalAttempts += 1;
  healthState.lastSuccessAt = new Date();
  detectTransition();
}

function recordFailure(reason: string): void {
  healthState.totalAttempts += 1;
  healthState.totalFailures += 1;
  healthState.lastFailureAt = new Date();
  healthState.lastError = reason.slice(0, 500);
  detectTransition();
}

// Compare the newly-computed healthy state against the previously-observed
// one. Only fire alerts on an actual flip, debounced by ALERT_COOLDOWN_MS.
function detectTransition(): void {
  const healthy = computeHealthy();
  const previous = healthState.lastObservedHealthy;

  if (previous === healthy) return;

  // Cooldown is a flap-protection guard: if we just alerted moments ago and
  // the state has already flipped, hold off rather than spamming. We do NOT
  // update `lastObservedHealthy` while suppressed — instead we schedule a
  // re-evaluation for when the cooldown elapses, so the recovery (or repeat
  // failure) alert still fires even if no further send attempts occur in
  // the meantime.
  const now = Date.now();
  if (healthState.lastAlertAt) {
    const elapsed = now - healthState.lastAlertAt.getTime();
    if (elapsed < ALERT_COOLDOWN_MS) {
      if (!pendingTransitionTimer) {
        const delay = ALERT_COOLDOWN_MS - elapsed + 50;
        pendingTransitionTimer = setTimeout(() => {
          pendingTransitionTimer = null;
          detectTransition();
        }, delay);
        // Don't keep the event loop alive purely for this timer.
        if (typeof pendingTransitionTimer.unref === "function") {
          pendingTransitionTimer.unref();
        }
      }
      return;
    }
  }

  healthState.lastObservedHealthy = healthy;
  healthState.lastAlertAt = new Date();

  // Fire-and-forget: never block the email send path on alerting.
  void emitHealthAlert(healthy).catch((err) => {
    console.error("[email] Failed to emit health alert:", err);
  });
}

async function emitHealthAlert(healthy: boolean): Promise<void> {
  const snapshot = getEmailHealth();
  const title = healthy
    ? "Email delivery recovered"
    : "Email delivery is failing";
  const body = healthy
    ? "Transactional email (password resets, invites, verification) is sending successfully again."
    : `Transactional email is failing to send. Members may not receive password resets, invites, or verification messages.${snapshot.lastError ? ` Last error: ${snapshot.lastError}` : ""}`;

  // Notify all admin users in-app (and over websocket if connected).
  try {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "admin"), eq(users.isActive, true)));

    if (admins.length > 0) {
      const inserted = await db
        .insert(userNotifications)
        .values(
          admins.map((a) => ({
            userId: a.id,
            type: "system" as const,
            title,
            body,
          }))
        )
        .returning();

      for (const notif of inserted) {
        broadcastToUser(notif.userId, {
          type: "notification",
          data: { ...notif, createdAt: notif.createdAt.toISOString() },
        });
      }
    }
  } catch (err) {
    console.error("[email] Failed to notify admins of health change:", err);
  }

  // Dispatch a webhook event so external integrations can also react.
  try {
    await dispatchEvent(
      healthy ? "email.health.recovered" : "email.health.failing",
      {
        healthy: snapshot.healthy,
        configured: snapshot.configured,
        lastSuccessAt: snapshot.lastSuccessAt,
        lastFailureAt: snapshot.lastFailureAt,
        lastError: snapshot.lastError,
        totalAttempts: snapshot.totalAttempts,
        totalFailures: snapshot.totalFailures,
      }
    );
  } catch (err) {
    console.error("[email] Failed to dispatch health webhook event:", err);
  }

  console.warn(
    `[email] Health transition: ${healthy ? "FAILING -> HEALTHY" : "HEALTHY -> FAILING"}`
  );
}

export interface EmailHealth {
  configured: boolean;
  healthy: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastError: string | null;
  totalAttempts: number;
  totalFailures: number;
}

export function getEmailHealth(): EmailHealth {
  const configured = isEmailConfigured();

  // Unhealthy if not configured, OR the most recent attempt was a failure.
  // If no attempts yet but configured, consider healthy (no signal of breakage).
  let healthy = configured;
  if (configured && healthState.lastFailureAt) {
    if (!healthState.lastSuccessAt || healthState.lastFailureAt > healthState.lastSuccessAt) {
      healthy = false;
    }
  }

  return {
    configured,
    healthy,
    lastSuccessAt: healthState.lastSuccessAt ? healthState.lastSuccessAt.toISOString() : null,
    lastFailureAt: healthState.lastFailureAt ? healthState.lastFailureAt.toISOString() : null,
    lastError: healthState.lastError,
    totalAttempts: healthState.totalAttempts,
    totalFailures: healthState.totalFailures,
  };
}

// Low-level SendGrid mail send via REST API
async function sendEmail(to: string, subject: string, htmlContent: string): Promise<boolean> {
  if (!SENDGRID_API_KEY) {
    console.log(`[email] SendGrid not configured — skipping email to ${to}: "${subject}"`);
    recordFailure("SendGrid not configured (SENDGRID_API_KEY missing)");
    return false;
  }

  try {
    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${SENDGRID_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: parseEmailAddress(EMAIL_FROM),
        subject,
        content: [{ type: "text/html", value: htmlContent }],
      }),
    });

    if (res.status === 202 || res.status === 200) {
      console.log(`[email] Sent "${subject}" to ${to}`);
      recordSuccess();
      return true;
    }

    const body = await res.text();
    console.error(`[email] SendGrid error ${res.status}: ${body}`);
    recordFailure(`SendGrid responded ${res.status}: ${body}`);
    return false;
  } catch (err) {
    console.error("[email] Send failed:", err);
    recordFailure(err instanceof Error ? err.message : "Unknown send error");
    return false;
  }
}

// Parse "Name <email>" or plain "email" format
function parseEmailAddress(from: string): { email: string; name?: string } {
  const match = from.match(/^(.+?)\s*<(.+?)>$/);
  if (match) return { name: match[1].trim(), email: match[2].trim() };
  return { email: from };
}

// Brand-consistent HTML email wrapper
function emailLayout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
          <tr>
            <td style="background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);padding:32px 40px;text-align:center;">
              <h1 style="margin:0;color:#c9a961;font-size:24px;font-weight:700;letter-spacing:1px;">LIONS NOT SHEEP</h1>
              <p style="margin:4px 0 0;color:#94a3b8;font-size:12px;letter-spacing:3px;text-transform:uppercase;">BROTHERHOOD</p>
            </td>
          </tr>
          <tr>
            <td style="padding:40px;">
              ${body}
            </td>
          </tr>
          <tr>
            <td style="padding:24px 40px;background:#fafafa;border-top:1px solid #e4e4e7;text-align:center;">
              <p style="margin:0;color:#a1a1aa;font-size:12px;">Lions Not Sheep Brotherhood</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// Send invite email with accept link
export async function sendInviteEmail(
  to: string,
  inviteLink: string,
  firstName?: string | null
): Promise<boolean> {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";

  const html = emailLayout(
    "You're Invited",
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">You've Been Invited!</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">${greeting}</p>
     <p style="margin:0 0 24px;color:#3f3f46;font-size:16px;line-height:1.6;">
       You've been personally invited to join the <strong>Lions Not Sheep Brotherhood</strong>.
       Click the button below to accept your invitation and create your account.
     </p>
     <div style="text-align:center;margin:32px 0;">
       <a href="${inviteLink}" style="display:inline-block;background:#c9a961;color:#1a1a2e;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">
         Accept Invitation
       </a>
     </div>
     <p style="margin:0;color:#71717a;font-size:14px;line-height:1.5;">
       This invitation expires in 7 days. If you didn't expect this email, you can safely ignore it.
     </p>`
  );

  return sendEmail(to, "You're invited to Lions Not Sheep Brotherhood", html);
}

// Send email verification link
export async function sendVerificationEmail(
  to: string,
  verifyLink: string,
  firstName?: string | null
): Promise<boolean> {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";

  const html = emailLayout(
    "Verify Your Email",
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">Verify Your Email</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">${greeting}</p>
     <p style="margin:0 0 24px;color:#3f3f46;font-size:16px;line-height:1.6;">
       Welcome to the <strong>Lions Not Sheep Brotherhood</strong>!
       Please verify your email address by clicking the button below.
     </p>
     <div style="text-align:center;margin:32px 0;">
       <a href="${verifyLink}" style="display:inline-block;background:#c9a961;color:#1a1a2e;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">
         Verify Email
       </a>
     </div>
     <p style="margin:0;color:#71717a;font-size:14px;line-height:1.5;">
       This link expires in 24 hours. If you didn't create an account, you can safely ignore this email.
     </p>`
  );

  return sendEmail(to, "Verify your email — Lions Not Sheep Brotherhood", html);
}

export async function sendPasswordResetEmail(
  to: string,
  resetLink: string,
  firstName?: string | null
): Promise<boolean> {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";

  const html = emailLayout(
    "Reset Your Password",
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">Reset Your Password</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">${greeting}</p>
     <p style="margin:0 0 24px;color:#3f3f46;font-size:16px;line-height:1.6;">
       We received a request to reset the password for your <strong>Lions Not Sheep Brotherhood</strong> account.
       Click the button below to set a new password.
     </p>
     <div style="text-align:center;margin:32px 0;">
       <a href="${resetLink}" style="display:inline-block;background:#c9a961;color:#1a1a2e;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">
         Reset Password
       </a>
     </div>
     <p style="margin:0 0 8px;color:#71717a;font-size:14px;line-height:1.5;">
       This link expires in 1 hour. If you didn't request a password reset, you can safely ignore this email.
     </p>
     <p style="margin:0;color:#71717a;font-size:14px;line-height:1.5;">
       If the button doesn't work, copy and paste this URL into your browser:<br/>
       <a href="${resetLink}" style="color:#c9a961;word-break:break-all;">${resetLink}</a>
     </p>`
  );

  return sendEmail(to, "Reset your password — Lions Not Sheep Brotherhood", html);
}

// Send payment-failure email when a Stripe recurring charge fails
export async function sendPaymentFailedEmail(
  to: string,
  billingLink: string,
  firstName?: string | null,
  failureReason?: string | null,
  amountDisplay?: string | null,
): Promise<boolean> {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";
  const amountLine = amountDisplay
    ? `<p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">We were unable to process your <strong>${amountDisplay}</strong> renewal payment.</p>`
    : `<p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">We were unable to process your renewal payment.</p>`;
  const reasonLine = failureReason
    ? `<p style="margin:0 0 16px;color:#71717a;font-size:14px;line-height:1.5;"><em>Reason from your bank: ${failureReason}</em></p>`
    : "";

  const html = emailLayout(
    "Payment Failed",
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">Your payment didn't go through</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">${greeting}</p>
     ${amountLine}
     ${reasonLine}
     <p style="margin:0 0 24px;color:#3f3f46;font-size:16px;line-height:1.6;">
       To keep your <strong>Lions Not Sheep Brotherhood</strong> access, please update your payment
       method. Once you do, we'll automatically retry the charge — no extra steps needed.
     </p>
     <div style="text-align:center;margin:32px 0;">
       <a href="${billingLink}" style="display:inline-block;background:#c9a961;color:#1a1a2e;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">
         Update Payment Method
       </a>
     </div>
     <p style="margin:0;color:#71717a;font-size:14px;line-height:1.5;">
       If you've already updated your card, you can safely ignore this email.
     </p>`
  );

  return sendEmail(to, "Action needed: your Lions Not Sheep payment failed", html);
}

// Email admins when a new stream recording has been processed and is ready
export interface RecordingReadyParams {
  title: string;
  hostName: string;
  startedAt: Date;
  durationMs: number | null;
  watchUrl: string;
  downloadUrl: string | null;
}

function formatDurationHuman(ms: number | null): string {
  if (ms == null || ms <= 0) return "Unknown";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export async function sendRecordingReadyEmail(
  to: string,
  params: RecordingReadyParams,
): Promise<boolean> {
  const startedDisplay = params.startedAt.toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  const durationDisplay = formatDurationHuman(params.durationMs);
  const downloadBlock = params.downloadUrl
    ? `<p style="margin:0 0 12px;color:#3f3f46;font-size:14px;line-height:1.6;">
         Need a copy? Use this one-time download link (expires in 7 days):<br/>
         <a href="${params.downloadUrl}" style="color:#c9a961;word-break:break-all;">${params.downloadUrl}</a>
       </p>`
    : "";

  const html = emailLayout(
    "Stream Recording Ready",
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">A new recording is ready</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">
       The recording for <strong>${params.title}</strong> has finished processing
       and is now available in Past Streams.
     </p>
     <table cellpadding="0" cellspacing="0" style="margin:16px 0 24px;font-size:14px;color:#3f3f46;">
       <tr><td style="padding:4px 16px 4px 0;color:#71717a;">Host</td><td style="padding:4px 0;">${params.hostName}</td></tr>
       <tr><td style="padding:4px 16px 4px 0;color:#71717a;">Started</td><td style="padding:4px 0;">${startedDisplay}</td></tr>
       <tr><td style="padding:4px 16px 4px 0;color:#71717a;">Duration</td><td style="padding:4px 0;">${durationDisplay}</td></tr>
     </table>
     <div style="text-align:center;margin:24px 0;">
       <a href="${params.watchUrl}" style="display:inline-block;background:#c9a961;color:#1a1a2e;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:600;font-size:16px;">
         Watch in App
       </a>
     </div>
     ${downloadBlock}`,
  );

  return sendEmail(to, `Stream recording ready: ${params.title}`, html);
}

// SendGrid admin monitoring API calls
export async function getSendGridActivity(params: Record<string, string>): Promise<unknown> {
  return sendGridGet("/v3/messages", params);
}

export async function getSendGridStats(params: Record<string, string>): Promise<unknown> {
  return sendGridGet("/v3/stats", params);
}

export async function getSendGridTemplates(): Promise<unknown> {
  return sendGridGet("/v3/templates", { generations: "dynamic", page_size: "50" });
}

export async function getSendGridSenders(): Promise<unknown> {
  return sendGridGet("/v3/verified_senders", {});
}

// Generic SendGrid GET request helper
async function sendGridGet(path: string, params: Record<string, string>): Promise<unknown> {
  if (!SENDGRID_API_KEY) {
    throw new Error("SendGrid not configured");
  }

  const url = new URL(`https://api.sendgrid.com${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${SENDGRID_API_KEY}` },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`SendGrid API error ${res.status}: ${body}`);
  }

  return res.json();
}

// Send notification when admin takes a moderation action against the user
export async function sendModerationActionEmail(
  to: string,
  action: "remove_content" | "warn_user" | "suspend_user" | "ban_user",
  firstName?: string | null,
  notes?: string | null,
): Promise<boolean> {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";
  const titles: Record<string, { subject: string; heading: string; body: string }> = {
    remove_content: {
      subject: "Your post was removed — Lions Not Sheep Brotherhood",
      heading: "Your content was removed",
      body: "A post you submitted was removed for violating our Community Guidelines.",
    },
    warn_user: {
      subject: "Community Guidelines warning — Lions Not Sheep Brotherhood",
      heading: "You've received a warning",
      body: "Our team reviewed a recent post and issued a warning for violating the Community Guidelines. Repeated violations may result in a suspension or ban.",
    },
    suspend_user: {
      subject: "Your account has been suspended — Lions Not Sheep Brotherhood",
      heading: "Account suspended",
      body: "Your account has been temporarily suspended for violating the Community Guidelines. You will not be able to post, comment, or message during the suspension period.",
    },
    ban_user: {
      subject: "Your account has been banned — Lions Not Sheep Brotherhood",
      heading: "Account banned",
      body: "Your account has been permanently banned from the Brotherhood for violating the Community Guidelines. If you believe this was in error, reply to this email.",
    },
  };

  const m = titles[action];
  const notesBlock = notes
    ? `<p style="margin:0 0 24px;color:#3f3f46;font-size:14px;line-height:1.5;background:#fafafa;padding:12px 16px;border-radius:6px;border-left:3px solid #c9a961;"><em>Reviewer note: ${escapeHtml(notes)}</em></p>`
    : "";

  const html = emailLayout(
    m.heading,
    `<h2 style="margin:0 0 16px;color:#1a1a2e;font-size:22px;">${m.heading}</h2>
     <p style="margin:0 0 12px;color:#3f3f46;font-size:16px;line-height:1.6;">${greeting}</p>
     <p style="margin:0 0 16px;color:#3f3f46;font-size:16px;line-height:1.6;">${m.body}</p>
     ${notesBlock}
     <p style="margin:0;color:#71717a;font-size:14px;line-height:1.5;">
       Questions or want to appeal? Reply to this email or contact
       <a href="mailto:support@lionsnotsheepden.com" style="color:#c9a961;">Support@LionsNotSheepden.com</a>.
     </p>`
  );

  return sendEmail(to, m.subject, html);
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
