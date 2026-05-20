import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import helmet from "helmet";
import rateLimit, { ipKeyGenerator, type Options as RateLimitOptions } from "express-rate-limit";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(helmet());

app.use(
  pinoHttp({
    logger,
    // Surface the X-Support-Session-Id header (set by the web client's
    // customFetch wrapper, generated once per browser install and
    // persisted in localStorage) on every access-log line. When a
    // user submits a diagnostic report, the report's
    // supportSessionId field can then be grepped against the access
    // log to retrieve every request that user's app made — context
    // that's invaluable for debugging "happened five minutes before
    // I clicked Submit" issues.
    customProps: (req) => {
      const raw = req.headers["x-support-session-id"];
      const supportSessionId = Array.isArray(raw) ? raw[0] : raw;
      return supportSessionId ? { supportSessionId } : {};
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

const isProduction = process.env.NODE_ENV === "production";
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
  : [];

// `trust proxy` MUST be configured in any environment behind a reverse proxy
// (Replit deployments are — see TRUST_PROXY="1" in artifact.toml). Without it
// `req.ip` resolves to the proxy address, which would collapse every client
// onto a single rate-limit bucket. Local dev falls through with no proxy
// trust, which is the correct behavior when binding directly to a port.
if (process.env.TRUST_PROXY) {
  const proxyVal = Number(process.env.TRUST_PROXY);
  if (!Number.isNaN(proxyVal)) {
    app.set("trust proxy", proxyVal);
  }
}

// Canonical host redirect (production only).
//
// When a Replit deployment has both a custom domain and the default
// `*.replit.app` domain attached, requests can land on either origin.
// That fragments saved passwords, Passkey / WebAuthn credentials, and
// FaceID autofill — all of which are bound to eTLD+1 by the browser
// and OS. The user reported sign-in credentials not persisting after
// the first save: the underlying cause is half their sessions land at
// `lions-not-sheep.replit.app` and half at `members.lionsnotsheep…`.
//
// We hard-redirect any GET/HEAD request whose Host header matches the
// `*.replit.app` (or `*.replit.dev` for staging-like deployments)
// pattern over to APP_URL with a 301. Only safe-method requests are
// redirected so that webhook POSTs from Stripe / Apple / Google can
// never be silently re-routed (a 301 → GET would lose the signed
// payload).
//
// Disabled when APP_URL is unset, when its hostname can't be parsed,
// or in non-production. The check is O(1) per request.
if (isProduction && process.env.APP_URL) {
  const canonicalUrl = process.env.APP_URL.replace(/\/+$/, "");
  let canonicalHost: string | null = null;
  try {
    canonicalHost = new URL(canonicalUrl).host;
  } catch {
    canonicalHost = null;
  }
  if (canonicalHost) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      const host = req.headers.host;
      if (!host || host === canonicalHost) return next();
      if (!host.endsWith(".replit.app") && !host.endsWith(".replit.dev")) {
        return next();
      }
      res.redirect(301, `${canonicalUrl}${req.originalUrl}`);
    });
  }
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.length > 0 && allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.length === 0) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  }),
);

app.use(cookieParser());
app.use(express.json({
  verify: (req: any, _res, buf) => {
    if (req.originalUrl?.includes("/billing/webhook") || req.originalUrl?.includes("/api/billing/webhook")) {
      req.rawBody = buf.toString();
    }
  },
}));
app.use(express.urlencoded({ extended: true }));

// Friendly 429 handler that always emits a JSON body containing both a human
// readable error message *and* a numeric `retryAfter` (seconds), so the web
// client can surface "please wait ~X minutes" instead of the raw status text.
// We also continue to set the standard `Retry-After` header (express-rate-limit
// does this automatically when standardHeaders is on) for any non-browser
// callers that respect it.
function rateLimitHandler(label: string): RateLimitOptions["handler"] {
  return (req, res, _next, options) => {
    const resetTime = (req as unknown as { rateLimit?: { resetTime?: Date } })
      .rateLimit?.resetTime;
    const retryAfterSeconds = resetTime
      ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
      : Math.ceil(options.windowMs / 1000);
    res.setHeader("Retry-After", String(retryAfterSeconds));
    res.status(options.statusCode).json({
      error:
        `Too many ${label} attempts. Please wait ${formatRetryAfter(retryAfterSeconds)} before trying again.`,
      retryAfter: retryAfterSeconds,
    });
  };
}

function formatRetryAfter(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

// Coarse per-IP fallback shared by every auth endpoint. We deliberately keep
// this looser than the per-route limiters below so a small group on one NAT
// can sign in together without triggering it; its job is purely to stop a
// single IP from hammering us across many routes.
const authIpFallbackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: rateLimitHandler("authentication"),
});

// Per-IP+email login limiter. Keying on the submitted email (lower-cased)
// means one user mistyping their password does not eat the budget for other
// people behind the same NAT. We also `skipSuccessfulRequests`, so a clean
// sign-in does NOT count toward the limit — only failed attempts do.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const ipPart = ipKeyGenerator(req.ip ?? "");
    const rawEmail =
      typeof req.body === "object" && req.body !== null
        ? (req.body as { email?: unknown }).email
        : undefined;
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
    return email ? `${ipPart}|${email}` : ipPart;
  },
  handler: rateLimitHandler("login"),
});

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: rateLimitHandler("registration"),
});

const forgotPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: rateLimitHandler("password reset"),
});

const twoFactorLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: rateLimitHandler("two-factor verification"),
});

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 200,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later" },
});

// Each auth route gets its own dedicated limiter so a burst on one endpoint
// (e.g. forgot-password) cannot starve another (e.g. login). The coarse
// per-IP fallback runs first as a safety net for genuine abuse.
app.use("/api/auth/login", authIpFallbackLimiter, loginLimiter);
app.use("/api/auth/register", authIpFallbackLimiter, registerLimiter);
app.use("/api/auth/forgot-password", authIpFallbackLimiter, forgotPasswordLimiter);
app.use("/api/auth/2fa/challenge", authIpFallbackLimiter, twoFactorLimiter);

app.use("/api", generalLimiter);

app.use("/api", router);

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err, method: req.method, url: req.originalUrl }, "Unhandled error");
  if (!res.headersSent) {
    res.status(500).json({ error: "Internal server error" });
  }
});

export default app;
