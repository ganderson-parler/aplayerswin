import { pgTable, serial, text, integer, timestamp, varchar, uniqueIndex, index } from "drizzle-orm/pg-core";
import { users } from "./users";

export const userBlocks = pgTable("user_blocks", {
  id: serial("id").primaryKey(),
  blockerId: integer("blocker_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  blockedId: integer("blocked_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("user_blocks_unique").on(table.blockerId, table.blockedId),
  index("user_blocks_blocker_idx").on(table.blockerId),
  index("user_blocks_blocked_idx").on(table.blockedId),
]);

export const contentHides = pgTable("content_hides", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  targetType: varchar("target_type", { length: 16 }).notNull(),
  targetId: text("target_id").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("content_hides_unique").on(table.userId, table.targetType, table.targetId),
  index("content_hides_user_idx").on(table.userId),
]);

export const contentReports = pgTable("content_reports", {
  id: serial("id").primaryKey(),
  ticketCode: varchar("ticket_code", { length: 12 }).notNull().unique(),
  reporterId: integer("reporter_id").references(() => users.id, { onDelete: "set null" }),
  targetType: varchar("target_type", { length: 16 }).notNull(),
  targetId: text("target_id").notNull(),
  targetAuthorId: integer("target_author_id").references(() => users.id, { onDelete: "set null" }),
  reason: varchar("reason", { length: 32 }).notNull(),
  details: text("details"),
  state: varchar("state", { length: 16 }).default("pending").notNull(),
  resolutionAction: varchar("resolution_action", { length: 32 }),
  resolutionNotes: text("resolution_notes"),
  reviewerId: integer("reviewer_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  resolvedAt: timestamp("resolved_at"),
}, (table) => [
  index("content_reports_state_idx").on(table.state, table.createdAt),
  index("content_reports_target_idx").on(table.targetType, table.targetId),
  index("content_reports_author_idx").on(table.targetAuthorId),
]);

// Generalized legal documents: Code of Conduct, Terms of Use, and Privacy
// Policy share one table because the lifecycle (publish, version, accept,
// audit) is identical and only the body differs. The `kind` column is the
// discriminator and is constrained to the literal values ('coc', 'terms',
// 'privacy') in the application layer (Zod) — varchar(16) is intentionally
// generous so the column never has to grow if we add a fourth document.
export const legalDocumentVersions = pgTable("legal_document_versions", {
  id: serial("id").primaryKey(),
  kind: varchar("kind", { length: 16 }).notNull(),
  version: varchar("version", { length: 32 }).notNull(),
  body: text("body").notNull(),
  publishedAt: timestamp("published_at").defaultNow().notNull(),
  isCurrent: integer("is_current").default(0).notNull(),
}, (table) => [
  uniqueIndex("legal_document_versions_kind_version_unique").on(table.kind, table.version),
]);

export const legalDocumentAcceptances = pgTable("legal_document_acceptances", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }).notNull(),
  kind: varchar("kind", { length: 16 }).notNull(),
  version: varchar("version", { length: 32 }).notNull(),
  acceptedAt: timestamp("accepted_at").defaultNow().notNull(),
  ipAddress: text("ip_address"),
}, (table) => [
  uniqueIndex("legal_acceptances_unique").on(table.userId, table.kind, table.version),
  index("legal_acceptances_user_idx").on(table.userId),
]);

export const contentFilterWords = pgTable("content_filter_words", {
  id: serial("id").primaryKey(),
  word: text("word").notNull().unique(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("content_filter_words_created_idx").on(table.createdAt),
]);

export const contentFilterAudit = pgTable("content_filter_audit", {
  id: serial("id").primaryKey(),
  action: varchar("action", { length: 16 }).notNull(),
  word: text("word").notNull(),
  actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("content_filter_audit_created_idx").on(table.createdAt),
]);

export type UserBlock = typeof userBlocks.$inferSelect;
export type ContentHide = typeof contentHides.$inferSelect;
export type ContentReport = typeof contentReports.$inferSelect;
export type LegalDocumentVersion = typeof legalDocumentVersions.$inferSelect;
export type LegalDocumentAcceptance = typeof legalDocumentAcceptances.$inferSelect;
export type ContentFilterWord = typeof contentFilterWords.$inferSelect;
export type ContentFilterAuditEntry = typeof contentFilterAudit.$inferSelect;
