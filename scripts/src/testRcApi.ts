import { createClient } from "@replit/revenuecat-sdk/client";
import { listProjects } from "@replit/revenuecat-sdk";

async function main() {
  const apiKey = process.env.REVENUECAT_SECRET_API_KEY;
  if (!apiKey) throw new Error("REVENUECAT_SECRET_API_KEY not set");
  console.log("Key prefix:", apiKey.slice(0, 8) + "...");

  const client = createClient({
    baseUrl: "https://api.revenuecat.com/v2",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });

  const { data, error, response } = await listProjects({ client, query: { limit: 5 } });
  console.log("HTTP status:", response?.status);
  console.log("Error:", JSON.stringify(error, null, 2));
  console.log("Data:", JSON.stringify(data, null, 2));
}

main().catch(console.error);
