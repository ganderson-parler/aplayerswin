import { pgTable, serial, text, boolean, timestamp, real, integer, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  username: text("username").unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull().default("member"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  isActive: boolean("is_active").default(true).notNull(),
  twoFactorSecret: text("two_factor_secret"),
  twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  emailVerificationToken: text("email_verification_token"),
  emailVerificationTokenExpiresAt: timestamp("email_verification_token_expires_at"),
  complimentaryAccess: boolean("complimentary_access").default(false).notNull(),
  mustChangePassword: boolean("must_change_password").default(false).notNull(),
  // Signup lifecycle for the hard subscription gate (Task #259).
  // 'active'           — fully provisioned account (paid, comp, admin-created, or pre-gate user)
  // 'pending_payment' — registered via the public signup form but has not yet completed checkout.
  //                     Cannot reach Home/Map/Messages/More/Profile/Settings; swept after 7 days
  //                     if no userSubscriptions / productPurchases / complimentaryAccess.
  signupStatus: text("signup_status").default("active").notNull(),
  deletionRequestedAt: timestamp("deletion_requested_at"),
  deletedAt: timestamp("deleted_at"),
  deletionSnapshot: jsonb("deletion_snapshot"),
  suspendedUntil: timestamp("suspended_until"),
  bannedAt: timestamp("banned_at"),
  warnedAt: timestamp("warned_at"),
  warnCount: integer("warn_count").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const userProfiles = pgTable("user_profiles", {
  id: serial("id").primaryKey(),
  userId: serial("user_id").references(() => users.id).unique().notNull(),
  bio: text("bio"),
  avatarUrl: text("avatar_url"),
  location: text("location"),
  website: text("website"),
  latitude: real("latitude"),
  longitude: real("longitude"),
  showOnMap: boolean("show_on_map").default(true).notNull(),
  notificationPreferences: text("notification_preferences").default("{}"),
  introVideoUrl: text("intro_video_url"),
  interests: text("interests"),
  lookingFor: text("looking_for"),
  haveToOffer: text("have_to_offer"),
  instagramUrl: text("instagram_url"),
  twitterUrl: text("twitter_url"),
  linkedinUrl: text("linkedin_url"),
  onboardingCompletedAt: timestamp("onboarding_completed_at"),
  themePreference: text("theme_preference").default("system").notNull(),
  updatedAt: timestamp("updated_at"),
});

export const invites = pgTable("invites", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  tokenHash: text("token_hash").notNull().unique(),
  status: text("status").notNull().default("pending"),
  invitedBy: serial("invited_by").references(() => users.id).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  acceptedAt: timestamp("accepted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: serial("user_id").references(() => users.id).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

export const devicePushTokens = pgTable("device_push_tokens", {
  id: serial("id").primaryKey(),
  userId: serial("user_id").references(() => users.id).notNull(),
  token: text("token").notNull(),
  platform: text("platform").notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type DevicePushToken = typeof devicePushTokens.$inferSelect;

export const insertUserSchema = createInsertSchema(users).omit({ id: true, createdAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type UserProfile = typeof userProfiles.$inferSelect;
export type Invite = typeof invites.$inferSelect;
