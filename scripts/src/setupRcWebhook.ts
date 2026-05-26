import { getUncachableRevenueCatClient } from "./revenueCatClient";
import {
  listWebhookIntegrations,
  createWebhookIntegration,
  updateWebhookIntegration,
} from "@replit/revenuecat-sdk";

const WEBHOOK_URL =
  "https://den.lionsnotsheepden.com/api/billing/iap/revenuecat/webhook";
const EVENTS = [
  "initial_purchase",
  "renewal",
  "cancellation",
  "expiration",
  "billing_issue",
  "uncancellation",
] as const;

async function main() {
  const projectId = process.env.REVENUECAT_PROJECT_ID;
  if (!projectId) throw new Error("REVENUECAT_PROJECT_ID not set");

  const webhookSecret = process.env.REVENUECAT_WEBHOOK_SECRET;
  if (!webhookSecret) throw new Error("REVENUECAT_WEBHOOK_SECRET not set");

  const client = await getUncachableRevenueCatClient();

  const { data: existing, error: listErr } = await listWebhookIntegrations({
    client,
    path: { project_id: projectId },
  });

  if (listErr) {
    console.error("Failed to list webhook integrations:", listErr);
    process.exit(1);
  }

  const existingWebhook = existing?.items?.find(
    (w: any) => w.url === WEBHOOK_URL
  );

  if (existingWebhook) {
    console.log(
      `Webhook already exists (id=${existingWebhook.id}), updating to ensure correct config…`
    );
    const { data, error } = await updateWebhookIntegration({
      client,
      path: { project_id: projectId, webhook_id: existingWebhook.id },
      body: {
        name: "Lions Not Sheep Den",
        url: WEBHOOK_URL,
        authorization_header: `Bearer ${webhookSecret}`,
        event_types: EVENTS as any,
      } as any,
    });
    if (error) {
      console.error("Failed to update webhook:", error);
      process.exit(1);
    }
    console.log("Webhook updated successfully:", data);
  } else {
    console.log("Creating new webhook integration…");
    const { data, error } = await createWebhookIntegration({
      client,
      path: { project_id: projectId },
      body: {
        name: "Lions Not Sheep Den",
        url: WEBHOOK_URL,
        authorization_header: `Bearer ${webhookSecret}`,
        event_types: EVENTS as any,
      } as any,
    });
    if (error) {
      console.error("Failed to create webhook:", error);
      process.exit(1);
    }
    console.log("Webhook created successfully:", data);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
