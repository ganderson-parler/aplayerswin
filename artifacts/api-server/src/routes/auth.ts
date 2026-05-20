import { Router, type IRouter } from "express";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { eq, and, sql, desc } from "drizzle-orm";
import { db } from "@workspace/db";
import { users, userProfiles, invites, referralCodes, referralClicks, referralLedger, referralSettings, passwordResetTokens, appSettings, legalDocumentVersions, legalDocumentAcceptances } from "@workspace/db/schema";
import { signToken, requireAuth } from "../shared/auth";
import { createNotification } from "../shared/notifications";
import { ok, error, getAppUrl } from "../shared/utils";
import { resolveMediaUrl } from "../lib/objectStorage";
import { generateSecret, generateUri, verifyCode } from "../shared/totp";
import { sendPasswordResetEmail, getEmailHealth } from "../services/email";
import { z } from "zod";
import jwt from "jsonwebtoken";

const router: IRouter = Router();

const registerSchema = z.object({
  email: z.string().email(),
  username: z.string().min(3).max(30),
  password: z.string().min(8),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  inviteToken: z.string().optional(),
  // App Review 1.2 / 5.1.1(v): legal acceptance must be captured at the
  // moment of account creation. All three documents (CoC, Terms, Privacy)
  // are required server-side; each accepted version is persisted to
  // legal_document_acceptances inside the same transaction as the user
  // row so we never have an account without a full audit trail.
  acceptedTerms: z.literal(true, {
    errorMap: () => ({ message: "You must accept the Terms of Use to register." }),
  }),
  acceptedCodeOfConductVersion: z.string().min(1, "Code of Conduct acceptance is required."),
  // Backwards compatibility: TestFlight builds shipped before May 2026
  // only know about the Code of Conduct and do not send Terms/Privacy
  // versions. When these fields are absent we resolve them server-side
  // to whichever version is currently published (see handler below).
  // The web build and any iOS build dated 2026-05+ sends all three
  // explicitly so the audit trail records exactly what the user saw.
  acceptedTermsVersion: z.string().min(1).optional(),
  acceptedPrivacyVersion: z.string().min(1).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string().min(8),
});

const forgotPasswordSchema = z.object({
  email: z.string().email(),
});

const resetPasswordSchema = z.object({
  token: z.string(),
  newPassword: z.string().min(8),
});

const twoFactorVerifySchema = z.object({ code: z.string() });
const twoFactorChallengeSchema = z.object({ tempToken: z.string(), code: z.string() });

function generateVerificationToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function createAndSendVerificationEmail(userId: number, email: string, firstName?: string | null): Promise<void> {
  const rawToken = generateVerificationToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await db.update(users).set({
    emailVerificationToken: tokenHash,
    emailVerificationTokenExpiresAt: expiresAt,
  }).where(eq(users.id, userId));

  const appUrl = getAppUrl();
  const verifyLink = `${appUrl}/api/auth/verify-email?token=${rawToken}`;

  console.log(`[auth] Verification email requested for user ${userId} (${email}); sending via ${process.env.EMAIL_FROM || "default sender"} to link ${appUrl}`);

  try {
    const { sendVerificationEmail } = await import("../services/email");
    const sent = await sendVerificationEmail(email, verifyLink, firstName);
    if (!sent) {
      console.error(`[auth] Verification email for user ${userId} (${email}) was NOT sent. Check SENDGRID_API_KEY, EMAIL_FROM verified sender, and SendGrid response above.`);
    } else {
      console.log(`[auth] Verification email accepted by SendGrid for user ${userId} (${email}).`);
    }
  } catch (err) {
    console.error(`[auth] Exception while sending verification email to ${email}:`, err);
  }
}

router.post("/auth/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const {
    email,
    username,
    password,
    firstName,
    lastName,
    inviteToken,
    acceptedCodeOfConductVersion,
    acceptedTermsVersion,
    acceptedPrivacyVersion,
  } = parsed.data;

  // Resolve Terms/Privacy versions for older mobile clients that didn't
  // send them. We pull whatever is currently published in a single query
  // so we can also surface a clean 503 if a required doc isn't seeded
  // yet (which would otherwise produce a confusing "Invalid version" 400
  // below). Newer clients pass both values explicitly and skip this.
  let resolvedTermsVersion: string | undefined = acceptedTermsVersion;
  let resolvedPrivacyVersion: string | undefined = acceptedPrivacyVersion;
  if (!resolvedTermsVersion || !resolvedPrivacyVersion) {
    const currentDocs = await db
      .select({
        kind: legalDocumentVersions.kind,
        version: legalDocumentVersions.version,
      })
      .from(legalDocumentVersions)
      .where(eq(legalDocumentVersions.isCurrent, 1));
    if (!resolvedTermsVersion) {
      resolvedTermsVersion = currentDocs.find((d) => d.kind === "terms")?.version;
    }
    if (!resolvedPrivacyVersion) {
      resolvedPrivacyVersion = currentDocs.find((d) => d.kind === "privacy")?.version;
    }
    if (!resolvedTermsVersion || !resolvedPrivacyVersion) {
      return error(res, "Required legal documents are not available", 503);
    }
  }

  // Validate every submitted legal-document version exists up-front so a
  // bad version fails fast (HTTP 400) rather than aborting the
  // transaction below with a foreign-key/uniqueness error the client
  // can't act on. We resolve all three with a single query for speed.
  const ACCEPTED: Array<{ kind: "coc" | "terms" | "privacy"; version: string }> = [
    { kind: "coc", version: acceptedCodeOfConductVersion },
    { kind: "terms", version: resolvedTermsVersion },
    { kind: "privacy", version: resolvedPrivacyVersion },
  ];
  const knownVersions = await db
    .select({
      kind: legalDocumentVersions.kind,
      version: legalDocumentVersions.version,
    })
    .from(legalDocumentVersions)
    .where(
      sql`(${legalDocumentVersions.kind}, ${legalDocumentVersions.version}) IN (
        ('coc', ${acceptedCodeOfConductVersion}),
        ('terms', ${resolvedTermsVersion}),
        ('privacy', ${resolvedPrivacyVersion})
      )`,
    );
  for (const wanted of ACCEPTED) {
    const found = knownVersions.find(
      (k) => k.kind === wanted.kind && k.version === wanted.version,
    );
    if (!found) {
      return error(
        res,
        `Invalid ${wanted.kind === "coc" ? "Code of Conduct" : wanted.kind === "terms" ? "Terms of Use" : "Privacy Policy"} version`,
        400,
      );
    }
  }

  const [settings] = await db.select().from(appSettings).limit(1);
  const sections = (settings?.enabledSections ?? {}) as Record<string, boolean>;
  const openRegistration = sections.openRegistration !== false;

  if (!openRegistration && !inviteToken) {
    return error(res, "Registration is currently invite-only", 403);
  }

  if (inviteToken) {
    const tokenHash = crypto.createHash("sha256").update(inviteToken).digest("hex");
    const [invite] = await db.select().from(invites)
      .where(and(eq(invites.tokenHash, tokenHash), eq(invites.status, "pending")))
      .limit(1);

    if (!invite) {
      return error(res, "Invalid or expired invite token", 400);
    }
    if (invite.expiresAt < new Date()) {
      await db.update(invites).set({ status: "expired" }).where(eq(invites.id, invite.id));
      return error(res, "Invite has expired", 400);
    }
    if (invite.email !== email.toLowerCase()) {
      return error(res, "Email does not match invite", 400);
    }
  }

  const existing = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (existing.length > 0) {
    return error(res, "Email already registered", 409);
  }

  const existingUsername = await db.select().from(users).where(eq(users.username, username)).limit(1);
  if (existingUsername.length > 0) {
    return error(res, "Username already taken", 409);
  }

  const passwordHash = await bcrypt.hash(password, 10);

  // Account creation, profile bootstrap, and Code of Conduct acceptance
  // are persisted in a single DB transaction so the user record cannot
  // exist without a matching `code_of_conduct_acceptances` row. This
  // satisfies App Review 1.2 (acceptance recorded with creation, not
  // best-effort post-hoc).
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || null;
  const user = await db.transaction(async (tx) => {
    const [created] = await tx.insert(users).values({
      email: email.toLowerCase(),
      username,
      passwordHash,
      firstName: firstName || null,
      lastName: lastName || null,
      role: "member",
      // Public web signup is gated behind payment (Task #259). The
      // first successful subscription event flips this to 'active'; a
      // 7-day sweep deletes accounts that never pay.
      signupStatus: "pending_payment",
    }).returning();

    await tx.insert(userProfiles).values({ userId: created.id });

    await tx.insert(legalDocumentAcceptances).values(
      ACCEPTED.map((a) => ({
        userId: created.id,
        kind: a.kind,
        version: a.version,
        ipAddress,
      })),
    );

    return created;
  });

  if (inviteToken) {
    const tokenHash = crypto.createHash("sha256").update(inviteToken).digest("hex");
    await db.update(invites)
      .set({ status: "accepted", acceptedAt: new Date() })
      .where(eq(invites.tokenHash, tokenHash));
  }

  const refCookie = req.cookies?.ref;
  if (refCookie) {
    try {
      const [refCode] = await db.select().from(referralCodes).where(eq(referralCodes.code, refCookie.toUpperCase()));
      if (refCode && refCode.userId !== user.id) {
        const [settings] = await db.select().from(referralSettings);
        const isActive = settings?.isActive !== false;
        if (isActive) {
          const discountPercent = settings?.discountPerReferral || 0.10;
          await db.insert(referralLedger).values({
            referrerId: refCode.userId,
            referredUserId: user.id,
            status: "active",
            discountPercent,
          }).onConflictDoNothing();

          const referredName = user.firstName
            ? `${user.firstName}${user.lastName ? " " + user.lastName : ""}`.trim()
            : user.email;
          createNotification({
            userId: refCode.userId,
            type: "referral",
            title: "New referral!",
            body: `${referredName} joined using your referral code.`,
            relatedId: String(user.id),
            relatedType: "user",
          }).catch(() => {});

          const [latestClick] = await db.select({ id: referralClicks.id })
            .from(referralClicks)
            .where(and(eq(referralClicks.referralCodeId, refCode.id), sql`${referralClicks.convertedUserId} IS NULL`))
            .orderBy(desc(referralClicks.createdAt))
            .limit(1);
          if (latestClick) {
            await db.update(referralClicks)
              .set({ convertedUserId: user.id, convertedAt: new Date() })
              .where(eq(referralClicks.id, latestClick.id));
          }

          res.clearCookie("ref", { path: "/" });
        }
      }
    } catch {}
  }

  createAndSendVerificationEmail(user.id, user.email, user.firstName);

  const token = signToken({ userId: user.id, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword });

  import("../services/webhook-dispatcher").then(({ dispatchEvent }) => {
    dispatchEvent("member.joined", {
      userId: user.id,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
    });
  }).catch(() => {});

  return ok(res, {
    token,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName,
      isActive: user.isActive,
      twoFactorEnabled: user.twoFactorEnabled,
      emailVerified: user.emailVerified,
      mustChangePassword: user.mustChangePassword,
      createdAt: user.createdAt.toISOString(),
    },
  }, 201);
});

router.post("/auth/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const { email, password } = parsed.data;

  const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (!user) {
    return error(res, "Invalid credentials", 401);
  }

  // Permanent deletion (post-7-day sweep) is terminal: no login is possible.
  if (user.deletedAt) {
    return error(res, "This account has been permanently deleted.", 410);
  }
  // A user inside their 7-day deletion grace period has `isActive=false`
  // but `deletionRequestedAt` set — login is allowed so they can navigate
  // to Settings → Safety & Account → Delete Account and cancel. The auth
  // middleware (`requireAuth`) gates everything except the cancel/status
  // and auth/me/logout endpoints during the grace window.
  if (!user.isActive && !user.deletionRequestedAt) {
    return error(res, "Account is deactivated", 403);
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return error(res, "Invalid credentials", 401);
  }

  if (user.twoFactorEnabled && user.twoFactorSecret) {
    const tempToken = jwt.sign(
      { userId: user.id, purpose: "2fa" },
      process.env.SESSION_SECRET!,
      { expiresIn: "5m" }
    );
    return ok(res, {
      token: "",
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
        isActive: user.isActive,
        twoFactorEnabled: user.twoFactorEnabled,
        emailVerified: user.emailVerified,
        mustChangePassword: user.mustChangePassword,
        createdAt: user.createdAt.toISOString(),
      },
      requiresTwoFactor: true,
      tempToken,
    });
  }

  const token = signToken({ userId: user.id, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword });

  return ok(res, {
    token,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName,
      isActive: user.isActive,
      twoFactorEnabled: user.twoFactorEnabled,
      emailVerified: user.emailVerified,
      mustChangePassword: user.mustChangePassword,
      createdAt: user.createdAt.toISOString(),
    },
  });
});

router.get("/auth/me", requireAuth, async (req, res) => {
  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  if (!user) {
    return error(res, "User not found", 404);
  }

  const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, user.id)).limit(1);

  let resolvedProfile = null;
  if (profile) {
    const [signedAvatarUrl, signedIntroVideoUrl] = await Promise.all([
      resolveMediaUrl(profile.avatarUrl),
      resolveMediaUrl(profile.introVideoUrl),
    ]);
    resolvedProfile = {
      bio: profile.bio,
      avatarUrl: signedAvatarUrl,
      location: profile.location,
      website: profile.website,
      latitude: profile.latitude,
      longitude: profile.longitude,
      showOnMap: profile.showOnMap,
      notificationPreferences: profile.notificationPreferences ? JSON.parse(profile.notificationPreferences) : {},
      introVideoUrl: signedIntroVideoUrl,
      interests: profile.interests ? (() => { try { return JSON.parse(profile.interests); } catch { return []; } })() : [],
      lookingFor: profile.lookingFor,
      haveToOffer: profile.haveToOffer,
      instagramUrl: profile.instagramUrl,
      twitterUrl: profile.twitterUrl,
      linkedinUrl: profile.linkedinUrl,
      onboardingCompletedAt: profile.onboardingCompletedAt ? profile.onboardingCompletedAt.toISOString() : null,
    };
  }

  return ok(res, {
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    firstName: user.firstName,
    lastName: user.lastName,
    isActive: user.isActive,
    twoFactorEnabled: user.twoFactorEnabled,
    emailVerified: user.emailVerified,
    // Surfaced so the Task #259 client subscription gate has a server-
    // authoritative comp bypass that does not depend on the freshness of
    // /billing/subscription.entitlements.
    complimentaryAccess: !!user.complimentaryAccess,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt.toISOString(),
    profile: resolvedProfile,
  });
});

router.get("/auth/verify-email", async (req, res) => {
  const token = req.query.token as string;
  if (!token) {
    const appUrl = getAppUrl();
    return res.redirect(`${appUrl}/app?emailVerification=invalid`);
  }

  const tokenHash = hashToken(token);

  const [user] = await db.select().from(users)
    .where(eq(users.emailVerificationToken, tokenHash))
    .limit(1);

  if (!user) {
    const appUrl = getAppUrl();
    return res.redirect(`${appUrl}/app?emailVerification=invalid`);
  }

  if (user.emailVerified) {
    const appUrl = getAppUrl();
    return res.redirect(`${appUrl}/app?emailVerification=already-verified`);
  }

  if (user.emailVerificationTokenExpiresAt && user.emailVerificationTokenExpiresAt < new Date()) {
    const appUrl = getAppUrl();
    return res.redirect(`${appUrl}/app?emailVerification=expired`);
  }

  await db.update(users).set({
    emailVerified: true,
    emailVerificationToken: null,
    emailVerificationTokenExpiresAt: null,
  }).where(eq(users.id, user.id));

  const appUrl = getAppUrl();
  return res.redirect(`${appUrl}/app?emailVerification=success`);
});

const RESEND_COOLDOWN_MS = 60 * 1000;

router.post("/auth/resend-verification", requireAuth, async (req, res) => {
  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  if (!user) {
    return error(res, "User not found", 404);
  }

  if (user.emailVerified) {
    return error(res, "Email is already verified", 400);
  }

  if (user.emailVerificationTokenExpiresAt) {
    const tokenCreatedAt = new Date(user.emailVerificationTokenExpiresAt.getTime() - 24 * 60 * 60 * 1000);
    if (Date.now() - tokenCreatedAt.getTime() < RESEND_COOLDOWN_MS) {
      return error(res, "Please wait before requesting another verification email", 429);
    }
  }

  await createAndSendVerificationEmail(user.id, user.email, user.firstName);

  return ok(res, { message: "Verification email sent" });
});

router.post("/auth/logout", (_req, res) => {
  return ok(res, { message: "Logged out" });
});

router.post("/auth/change-password", requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  if (!user) {
    return error(res, "User not found", 404);
  }

  const valid = await bcrypt.compare(parsed.data.currentPassword, user.passwordHash);
  if (!valid) {
    return error(res, "Current password is incorrect", 400);
  }

  const newHash = await bcrypt.hash(parsed.data.newPassword, 10);
  await db.update(users).set({ passwordHash: newHash, mustChangePassword: false }).where(eq(users.id, user.id));

  const freshToken = signToken({ userId: user.id, email: user.email, role: user.role, mustChangePassword: false });

  return ok(res, { message: "Password changed successfully", token: freshToken });
});

router.post("/auth/2fa/setup", requireAuth, async (req, res) => {
  const secret = generateSecret();
  const otpauthUrl = generateUri(req.user!.email, process.env.APP_NAME || "Community App", secret);

  await db.update(users).set({ twoFactorSecret: secret }).where(eq(users.id, req.user!.userId));

  return ok(res, { secret, otpauthUrl });
});

router.post("/auth/2fa/verify", requireAuth, async (req, res) => {
  const parsed = twoFactorVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const [user] = await db.select().from(users).where(eq(users.id, req.user!.userId)).limit(1);
  if (!user || !user.twoFactorSecret) {
    return error(res, "2FA not set up", 400);
  }

  const valid = verifyCode(parsed.data.code, user.twoFactorSecret);
  if (!valid) {
    return error(res, "Invalid code", 400);
  }

  await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, user.id));

  return ok(res, { message: "2FA enabled" });
});

router.delete("/auth/2fa", requireAuth, async (req, res) => {
  await db.update(users).set({ twoFactorEnabled: false, twoFactorSecret: null }).where(eq(users.id, req.user!.userId));
  return ok(res, { message: "2FA disabled" });
});

router.post("/auth/2fa/challenge", async (req, res) => {
  const parsed = twoFactorChallengeSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  try {
    const decoded = jwt.verify(parsed.data.tempToken, process.env.SESSION_SECRET!) as { userId: number; purpose: string };
    if (decoded.purpose !== "2fa") {
      return error(res, "Invalid token", 400);
    }

    const [user] = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
    if (!user || !user.twoFactorSecret) {
      return error(res, "User not found", 404);
    }

    const valid = verifyCode(parsed.data.code, user.twoFactorSecret);
    if (!valid) {
      return error(res, "Invalid code", 400);
    }

    const token = signToken({ userId: user.id, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword });

    return ok(res, {
      token,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
        isActive: user.isActive,
        twoFactorEnabled: user.twoFactorEnabled,
        emailVerified: user.emailVerified,
        mustChangePassword: user.mustChangePassword,
        createdAt: user.createdAt.toISOString(),
      },
    });
  } catch {
    return error(res, "Invalid or expired token", 400);
  }
});

// Public, non-enumerating signal of whether transactional email delivery is
// currently working. Used by the forgot-password page to show a "having
// trouble? contact support" hint when the system already knows email is
// broken, so members aren't left waiting for an email that will never arrive.
router.get("/auth/email-status", (_req, res) => {
  const health = getEmailHealth();
  return ok(res, {
    healthy: health.healthy,
    configured: health.configured,
  });
});

router.post("/auth/forgot-password", async (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const { email } = parsed.data;

  const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);

  if (!user) {
    return ok(res, { message: "If an account with that email exists, a reset link has been sent." });
  }

  if (!user.isActive) {
    return ok(res, { message: "If an account with that email exists, a reset link has been sent." });
  }

  await db.update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.userId, user.id), sql`${passwordResetTokens.usedAt} IS NULL`));

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

  await db.insert(passwordResetTokens).values({
    userId: user.id,
    tokenHash,
    expiresAt,
  });

  const appUrl = getAppUrl();
  const resetLink = `${appUrl}/auth/reset-password?token=${rawToken}`;

  console.log(`[auth] Password reset requested for user ${user.id} (${user.email}); sending email via ${process.env.EMAIL_FROM || "default sender"} to link ${appUrl}`);

  try {
    const sent = await sendPasswordResetEmail(user.email, resetLink, user.firstName);
    if (!sent) {
      console.error(`[auth] Password reset email for user ${user.id} (${user.email}) was NOT sent. Check SENDGRID_API_KEY, EMAIL_FROM verified sender, and SendGrid response above.`);
    } else {
      console.log(`[auth] Password reset email accepted by SendGrid for user ${user.id} (${user.email}).`);
    }
  } catch (err) {
    console.error(`[auth] Exception while sending password reset email to ${user.email}:`, err);
  }

  return ok(res, { message: "If an account with that email exists, a reset link has been sent." });
});

router.post("/auth/reset-password", async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return error(res, "Validation failed", 400);
  }

  const { token, newPassword } = parsed.data;

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

  const [consumed] = await db.update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(
      eq(passwordResetTokens.tokenHash, tokenHash),
      sql`${passwordResetTokens.usedAt} IS NULL`,
      sql`${passwordResetTokens.expiresAt} > NOW()`
    ))
    .returning();

  if (!consumed) {
    const [expiredToken] = await db.select({ id: passwordResetTokens.id }).from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, tokenHash))
      .limit(1);

    if (expiredToken) {
      return error(res, "Reset token has expired. Please request a new password reset link.", 400);
    }
    return error(res, "Invalid or expired reset token", 400);
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await db.update(users).set({ passwordHash }).where(eq(users.id, consumed.userId));

  return ok(res, { message: "Password has been reset successfully. You can now log in with your new password." });
});

export default router;
