import { logger } from "./logger";

interface EnvVarDef {
  name: string;
  required: boolean;
  service: string;
  description: string;
}

const ENV_VARS: EnvVarDef[] = [
  {
    name: "DATABASE_URL",
    required: true,
    service: "Database",
    description: "PostgreSQL connection string",
  },
  {
    name: "SESSION_SECRET",
    required: true,
    service: "Auth",
    description: "JWT signing secret (must not be the default in production)",
  },
  {
    name: "PORT",
    required: true,
    service: "Server",
    description: "HTTP listen port",
  },
  {
    name: "STRIPE_SECRET_KEY",
    required: false,
    service: "Stripe",
    description: "Stripe API secret key for billing",
  },
  {
    name: "STRIPE_WEBHOOK_SECRET",
    required: false,
    service: "Stripe",
    description: "Stripe webhook signature verification secret",
  },
  {
    name: "STRIPE_CONNECTED_ACCOUNT_ID",
    required: false,
    service: "Stripe",
    description: "Stripe Connect account ID for platform billing",
  },
  {
    name: "SENDGRID_API_KEY",
    required: false,
    service: "SendGrid",
    description: "SendGrid API key for transactional email",
  },
  {
    name: "PUBLIC_OBJECT_SEARCH_PATHS",
    required: false,
    service: "Object Storage",
    description: "Comma-separated public bucket paths",
  },
  {
    name: "PRIVATE_OBJECT_DIR",
    required: false,
    service: "Object Storage",
    description: "Private object storage directory path",
  },
  {
    name: "AI_INTEGRATIONS_ANTHROPIC_BASE_URL",
    required: false,
    service: "Anthropic AI",
    description: "Anthropic AI proxy base URL",
  },
  {
    name: "AI_INTEGRATIONS_ANTHROPIC_API_KEY",
    required: false,
    service: "Anthropic AI",
    description: "Anthropic AI proxy API key",
  },
  {
    name: "APPLE_KEY_ID",
    required: false,
    service: "Apple IAP",
    description: "App Store Connect API key ID for App Store Server API v2",
  },
  {
    name: "APPLE_ISSUER_ID",
    required: false,
    service: "Apple IAP",
    description: "App Store Connect issuer ID for App Store Server API v2",
  },
  {
    name: "APPLE_PRIVATE_KEY",
    required: false,
    service: "Apple IAP",
    description: "App Store Connect private key (PEM) for App Store Server API v2",
  },
  {
    name: "APPLE_BUNDLE_ID",
    required: false,
    service: "Apple IAP",
    description: "iOS app bundle identifier for receipt validation",
  },
  {
    name: "GOOGLE_SERVICE_ACCOUNT_KEY",
    required: false,
    service: "Google Play IAP",
    description: "Google Play service account JSON key for purchase verification",
  },
  {
    name: "GOOGLE_PLAY_PACKAGE_NAME",
    required: false,
    service: "Google Play IAP",
    description: "Android app package name — must match brand.config.ts bundleId (e.g., com.mycompany.myapp)",
  },
  {
    name: "HMS_WEBHOOK_SECRET",
    required: true,
    service: "100ms Webhook",
    description:
      "Shared secret sent by 100ms in the Authorization header (Bearer ...) on every webhook call",
  },
  {
    name: "R2_ACCOUNT_ENDPOINT",
    required: false,
    service: "R2 Recordings",
    description:
      "Cloudflare R2 S3-compatible endpoint, e.g. https://<account>.r2.cloudflarestorage.com",
  },
  {
    name: "R2_BUCKET",
    required: false,
    service: "R2 Recordings",
    description: "Cloudflare R2 bucket name where 100ms uploads recordings",
  },
  {
    name: "R2_ACCESS_KEY_ID",
    required: false,
    service: "R2 Recordings",
    description: "Cloudflare R2 access key ID",
  },
  {
    name: "R2_SECRET_ACCESS_KEY",
    required: false,
    service: "R2 Recordings",
    description: "Cloudflare R2 secret access key",
  },
  {
    name: "ADMIN_NOTIFICATION_EMAIL",
    required: false,
    service: "Admin Notifications",
    description:
      "Email address that receives admin notifications (recording-ready, etc). Falls back to first admin user.",
  },
  {
    name: "APP_NAME",
    required: false,
    service: "Branding",
    description:
      "App display name used in TOTP issuer label (authenticator apps). Falls back to 'Community App'.",
  },
];

interface ServiceStatus {
  name: string;
  status: "active" | "disabled" | "partial";
  details: string[];
}

export function validateEnvironment(): void {
  const missing: EnvVarDef[] = [];

  for (const v of ENV_VARS) {
    const value = process.env[v.name];
    if (!value && v.required) {
      missing.push(v);
    }
  }

  if (
    process.env.SESSION_SECRET === "dev-secret-change-me" &&
    process.env.NODE_ENV === "production"
  ) {
    missing.push({
      name: "SESSION_SECRET",
      required: true,
      service: "Auth",
      description:
        "SESSION_SECRET is set to the insecure default value in production — set a strong random secret",
    });
  }

  if (missing.length > 0) {
    const lines = missing.map(
      (v) => `  - ${v.name}: ${v.description} [${v.service}]`,
    );
    const message = [
      "Required environment configuration errors:",
      ...lines,
      "",
      "The server cannot start without resolving these. Fix them and restart.",
    ].join("\n");

    logger.fatal(message);
    throw new Error(message);
  }

  const serviceMap = new Map<string, ServiceStatus>();

  for (const v of ENV_VARS) {
    if (v.required) continue;

    let svc = serviceMap.get(v.service);
    if (!svc) {
      svc = { name: v.service, status: "active", details: [] };
      serviceMap.set(v.service, svc);
    }

    if (!process.env[v.name]) {
      svc.details.push(`${v.name} not set`);
    }
  }

  const services = Array.from(serviceMap.values());

  for (const svc of services) {
    const relatedVars = ENV_VARS.filter(
      (v) => v.service === svc.name && !v.required,
    );
    const missingCount = svc.details.length;
    if (missingCount === relatedVars.length) {
      svc.status = "disabled";
    } else if (missingCount > 0) {
      svc.status = "partial";
    }
  }

  for (const svc of services) {
    if (svc.status === "disabled") {
      const vars = svc.details.map((d) => d.replace(" not set", "")).join(", ");
      logger.warn(
        `${svc.name} is disabled — set ${vars} to enable`,
      );
    } else if (svc.status === "partial") {
      logger.warn(
        `${svc.name} is partially configured — missing: ${svc.details.join(", ")}`,
      );
    }
  }

  const summary: string[] = ["Service status:"];
  const requiredServices = ["Database", "Auth", "Server"];
  for (const name of requiredServices) {
    summary.push(`  [active]   ${name}`);
  }

  for (const svc of services) {
    const icon =
      svc.status === "active"
        ? "[active]  "
        : svc.status === "partial"
          ? "[partial] "
          : "[disabled]";
    summary.push(`  ${icon} ${svc.name}`);
    if (svc.status !== "active") {
      for (const d of svc.details) {
        summary.push(`             - ${d}`);
      }
    }
  }

  logger.info(summary.join("\n"));
}
