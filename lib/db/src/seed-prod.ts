import { db } from "./index";
import { users, appSettings } from "./schema";
import bcrypt from "bcrypt";
import { eq } from "drizzle-orm";

async function seedProd() {
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminEmail || !adminPassword) {
    console.error("ADMIN_EMAIL and ADMIN_PASSWORD environment variables are required.");
    process.exit(1);
  }

  console.log("Running production seed...");

  const [existingAdmin] = await db.select().from(users).where(eq(users.email, adminEmail)).limit(1);

  if (!existingAdmin) {
    const adminHash = await bcrypt.hash(adminPassword, 10);

    await db.insert(users).values({
      email: adminEmail,
      username: "admin",
      passwordHash: adminHash,
      role: "admin",
    });

    console.log(`Admin account created: ${adminEmail}`);
  } else {
    console.log("Admin account already exists. Skipping user creation.");
  }

  const [existingSettings] = await db.select().from(appSettings).limit(1);
  if (!existingSettings) {
    await db.insert(appSettings).values({
      appName: "Lions Not Sheep Brotherhood",
      primaryColor: "#d97706",
      gradientStart: "#f59e0b",
      gradientEnd: "#d97706",
    });
    console.log("Default app settings created.");
  } else {
    console.log("App settings already exist. Skipping.");
  }

  console.log("Production seed complete!");
  process.exit(0);
}

seedProd().catch((e) => {
  console.error("Production seed failed:", e);
  process.exit(1);
});
