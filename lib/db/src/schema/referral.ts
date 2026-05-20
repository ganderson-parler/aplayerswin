import { pgTable, serial, text, boolean, timestamp, integer, real } from "drizzle-orm/pg-core";
import { users } from "./users";

export const referralCodes = pgTable("referral_codes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).unique().notNull(),
  code: text("code").unique().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const referralClicks = pgTable("referral_clicks", {
  id: serial("id").primaryKey(),
  referralCodeId: integer("referral_code_id").references(() => referralCodes.id).notNull(),
  ipHash: text("ip_hash"),
  userAgent: text("user_agent"),
  referrer: text("referrer"),
  landingPage: text("landing_page"),
  convertedUserId: integer("converted_user_id").references(() => users.id),
  convertedAt: timestamp("converted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const referralLedger = pgTable("referral_ledger", {
  id: serial("id").primaryKey(),
  referrerId: integer("referrer_id").references(() => users.id).notNull(),
  referredUserId: integer("referred_user_id").references(() => users.id).unique().notNull(),
  status: text("status").default("active").notNull(),
  discountPercent: real("discount_percent").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deactivatedAt: timestamp("deactivated_at"),
});

export const referralSettings = pgTable("referral_settings", {
  id: serial("id").primaryKey(),
  discountPerReferral: real("discount_per_referral").default(0.10).notNull(),
  maxDiscountPercent: real("max_discount_percent").default(1.0).notNull(),
  referralWindowDays: integer("referral_window_days").default(30).notNull(),
  cookieDurationDays: integer("cookie_duration_days").default(90).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  updatedAt: timestamp("updated_at"),
});

export type ReferralCode = typeof referralCodes.$inferSelect;
export type ReferralClick = typeof referralClicks.$inferSelect;
export type ReferralLedgerEntry = typeof referralLedger.$inferSelect;
export type ReferralSettingsRow = typeof referralSettings.$inferSelect;
