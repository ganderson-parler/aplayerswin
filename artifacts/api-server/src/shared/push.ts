import { db } from "@workspace/db";
import { devicePushTokens, userNotifications } from "@workspace/db/schema";
import { eq, and, count } from "drizzle-orm";
import type { App as FirebaseApp } from "firebase-admin/app";
import type { Messaging } from "firebase-admin/messaging";
import http2 from "node:http2";
import { isBlockedBetween } from "./safety";

let firebaseApp: FirebaseApp | null = null;
let messaging: Messaging | null = null;

async function getMessaging(): Promise<Messaging | null> {
  if (messaging) return messaging;

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!serviceAccountJson) return null;

  try {
    const admin = await import("firebase-admin");
    const serviceAccount = JSON.parse(serviceAccountJson);

    if (!firebaseApp) {
      firebaseApp = admin.default.initializeApp({
        credential: admin.default.credential.cert(serviceAccount),
      });
    }

    messaging = admin.default.messaging();
    return messaging;
  } catch (err: unknown) {
    console.warn("Firebase messaging initialization failed:", err);
    return null;
  }
}

let apnsJwt: { token: string; issuedAt: number } | null = null;

function derToRaw(derSig: Buffer): Buffer {
  let offset = 2;
  const rLength = derSig[offset + 1];
  offset += 2;
  const rBytes = derSig.subarray(offset, offset + rLength);
  offset += rLength;
  const sLength = derSig[offset + 1];
  offset += 2;
  const sBytes = derSig.subarray(offset, offset + sLength);

  const r = rBytes.length > 32 ? rBytes.subarray(rBytes.length - 32) : Buffer.concat([Buffer.alloc(32 - rBytes.length), rBytes]);
  const s = sBytes.length > 32 ? sBytes.subarray(sBytes.length - 32) : Buffer.concat([Buffer.alloc(32 - sBytes.length), sBytes]);
  return Buffer.concat([r, s]);
}

function normalizeApnsKey(raw: string): string {
  let v = raw;
  if (v.charCodeAt(0) === 0xfeff) v = v.slice(1);
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  v = v.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
  if (!v.includes("-----BEGIN")) {
    try {
      const decoded = Buffer.from(v.replace(/\s+/g, ""), "base64").toString("utf-8");
      if (decoded.includes("-----BEGIN")) v = decoded;
    } catch {}
  }
  if (!v.includes("-----BEGIN")) {
    const body = v.replace(/\s+/g, "");
    v = `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join("\n") ?? body}\n-----END PRIVATE KEY-----\n`;
  }
  if (!v.endsWith("\n")) v += "\n";
  if (!v.includes("-----BEGIN") || !v.includes("-----END")) {
    console.warn(
      "[apns] key looks malformed after normalization:",
      `len=${v.length}`,
      `hasBegin=${v.includes("-----BEGIN")}`,
      `hasEnd=${v.includes("-----END")}`
    );
  }
  return v;
}

function getApnsJwt(): string | null {
  const keyBase64 = process.env.APNS_KEY;
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  if (!keyBase64 || !keyId || !teamId) return null;

  const now = Math.floor(Date.now() / 1000);
  if (apnsJwt && now - apnsJwt.issuedAt < 3000) {
    return apnsJwt.token;
  }

  try {
    const crypto = require("node:crypto");
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: keyId })).toString("base64url");
    const claims = Buffer.from(JSON.stringify({ iss: teamId, iat: now })).toString("base64url");
    const signingInput = `${header}.${claims}`;

    const keyPem = normalizeApnsKey(keyBase64);
    const keyObject = crypto.createPrivateKey({ key: keyPem, format: "pem" });
    const sign = crypto.createSign("SHA256");
    sign.update(signingInput);
    const derSig = sign.sign(keyObject);
    const rawSig = derToRaw(derSig).toString("base64url");

    const token = `${signingInput}.${rawSig}`;
    apnsJwt = { token, issuedAt: now };
    return token;
  } catch (err: unknown) {
    console.warn("APNs JWT generation failed:", err);
    return null;
  }
}

const APNS_BUNDLE_ID = process.env.APPLE_BUNDLE_ID || "com.example.app";
const APNS_HOST = process.env.APNS_PRODUCTION === "true"
  ? "api.push.apple.com"
  : "api.sandbox.push.apple.com";
console.info(
  "[apns] startup config:",
  `host=${APNS_HOST}`,
  `topic=${APNS_BUNDLE_ID}`,
  `APNS_PRODUCTION=${process.env.APNS_PRODUCTION ?? "(unset)"}`
);

const APNS_INVALID_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "Unregistered",
  "DeviceTokenNotForTopic",
]);

let apnsClient: http2.ClientHttp2Session | null = null;
let apnsClientIdle: ReturnType<typeof setTimeout> | null = null;
const APNS_IDLE_TIMEOUT = 60_000;

function clearApnsClient() {
  if (apnsClientIdle) {
    clearTimeout(apnsClientIdle);
    apnsClientIdle = null;
  }
  if (apnsClient && !apnsClient.closed && !apnsClient.destroyed) {
    apnsClient.close();
  }
  apnsClient = null;
}

function scheduleApnsIdle(session: http2.ClientHttp2Session) {
  if (apnsClientIdle) {
    clearTimeout(apnsClientIdle);
  }
  apnsClientIdle = setTimeout(() => {
    if (apnsClient === session) {
      clearApnsClient();
    }
  }, APNS_IDLE_TIMEOUT);
}

function getApnsClient(): http2.ClientHttp2Session {
  if (apnsClient && !apnsClient.closed && !apnsClient.destroyed) {
    scheduleApnsIdle(apnsClient);
    return apnsClient;
  }

  clearApnsClient();
  const session = http2.connect(`https://${APNS_HOST}`);
  session.on("error", () => {
    if (apnsClient === session) clearApnsClient();
  });
  session.on("goaway", () => {
    if (apnsClient === session) clearApnsClient();
  });
  apnsClient = session;
  scheduleApnsIdle(session);
  return session;
}

interface ApnsResult {
  success: boolean;
  reason?: string;
}

async function sendApns(
  deviceToken: string,
  payload: PushPayload,
  badge: number
): Promise<ApnsResult> {
  const jwt = getApnsJwt();
  if (!jwt) return { success: false };

  return new Promise((resolve) => {
    let client: http2.ClientHttp2Session;
    try {
      client = getApnsClient();
    } catch {
      return resolve({ success: false });
    }

    const apnsPayload = JSON.stringify({
      aps: {
        alert: {
          title: payload.title,
          body: payload.body || undefined,
        },
        badge,
        sound: "default",
      },
      ...(payload.data || {}),
    });

    const req = client.request({
      ":method": "POST",
      ":path": `/3/device/${deviceToken}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": APNS_BUNDLE_ID,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(apnsPayload),
    });

    req.setEncoding("utf8");
    let responseData = "";
    let statusCode = 0;
    let resolved = false;

    const finish = (result: ApnsResult) => {
      if (resolved) return;
      resolved = true;
      resolve(result);
    };

    req.on("response", (headers) => {
      statusCode = headers[":status"] as number;
    });

    req.on("data", (chunk) => {
      responseData += chunk;
    });

    req.on("end", () => {
      if (statusCode === 200) {
        finish({ success: true });
      } else {
        let reason: string | undefined;
        try {
          const parsed = JSON.parse(responseData);
          reason = parsed.reason;
        } catch {}
        console.warn(`APNs send failed (${statusCode}):`, responseData);
        finish({ success: false, reason });
      }
    });

    req.on("error", () => {
      finish({ success: false });
    });

    req.write(apnsPayload);
    req.end();

    setTimeout(() => {
      finish({ success: false });
    }, 10000);
  });
}

interface PushPayload {
  title: string;
  body?: string | null;
  data?: Record<string, string>;
}

export async function sendPushToUser(
  userId: number,
  payload: PushPayload,
  actorId?: number,
): Promise<{ sent: number; failed: number }> {
  // Apple App Review 1.2: do not deliver pushes between blocked parties
  if (actorId && actorId !== userId) {
    if (await isBlockedBetween(userId, actorId)) {
      return { sent: 0, failed: 0 };
    }
  }
  const tokens = await db
    .select({ id: devicePushTokens.id, token: devicePushTokens.token, platform: devicePushTokens.platform })
    .from(devicePushTokens)
    .where(and(eq(devicePushTokens.userId, userId), eq(devicePushTokens.isActive, true)));

  if (tokens.length === 0) {
    return { sent: 0, failed: 0 };
  }

  const fcm = await getMessaging();
  const iosDevices = tokens.filter((t) => t.platform === "ios");
  const androidDevices = tokens.filter((t) => t.platform === "android");

  let sent = 0;
  let failed = 0;
  const invalidTokenIds: number[] = [];

  for (const device of androidDevices) {
    if (!fcm) {
      failed++;
      continue;
    }
    try {
      await fcm.send({
        token: device.token,
        notification: {
          title: payload.title,
          body: payload.body || undefined,
        },
        data: payload.data || {},
        android: {
          priority: "high" as const,
          notification: {
            sound: "default",
            channelId: "default",
          },
        },
      });
      sent++;
    } catch (err: unknown) {
      failed++;
      const errCode = err instanceof Error ? (err as Error & { code?: string }).code : undefined;
      if (
        errCode === "messaging/registration-token-not-registered" ||
        errCode === "messaging/invalid-registration-token"
      ) {
        invalidTokenIds.push(device.id);
      }
    }
  }

  if (iosDevices.length > 0) {
    const [unreadResult] = await db
      .select({ value: count() })
      .from(userNotifications)
      .where(and(eq(userNotifications.userId, userId), eq(userNotifications.isRead, false)));
    const badge = unreadResult?.value ?? 0;

    for (const device of iosDevices) {
      const result = await sendApns(device.token, payload, badge);
      if (result.success) {
        sent++;
      } else {
        failed++;
        if (result.reason && APNS_INVALID_TOKEN_REASONS.has(result.reason)) {
          invalidTokenIds.push(device.id);
        }
      }
    }
  }

  if (invalidTokenIds.length > 0) {
    for (const id of invalidTokenIds) {
      await db
        .update(devicePushTokens)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(devicePushTokens.id, id));
    }
  }

  return { sent, failed };
}
