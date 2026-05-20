import { pgTable, serial, text, jsonb, timestamp } from "drizzle-orm/pg-core";

export const appSettings = pgTable("app_settings", {
  id: serial("id").primaryKey(),
  appName: text("app_name").default("Lions Not Sheep"),
  primaryColor: text("primary_color"),
  gradientStart: text("gradient_start"),
  gradientEnd: text("gradient_end"),
  logoUrl: text("logo_url"),
  fontFamily: text("font_family"),
  hmsAccessKey: text("hms_access_key"),
  hmsSecret: text("hms_secret"),
  hmsRoomId: text("hms_room_id"),
  hmsTemplateId: text("hms_template_id"),
  hmsRoomCodeHost: text("hms_room_code_host"),
  hmsRoomCodeGuest: text("hms_room_code_guest"),
  hmsBreakoutRoomCodes: jsonb("hms_breakout_room_codes").$type<string[]>().default([]),
  enabledSections: jsonb("enabled_sections").default({
    feed: true,
    messaging: true,
    lms: true,
    streaming: true,
    referral: true,
    agents: true,
  }),
  updatedAt: timestamp("updated_at"),
});

export type AppSettings = typeof appSettings.$inferSelect;
