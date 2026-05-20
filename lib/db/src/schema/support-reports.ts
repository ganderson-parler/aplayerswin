import { pgTable, serial, text, timestamp, integer, boolean, varchar, jsonb, index } from "drizzle-orm/pg-core";
import { users } from "./users";

/**
 * Diagnostic reports submitted from the in-app App Diagnostics screen.
 *
 * Workflow: a user hits "Submit Report" in the App Diagnostics modal,
 * the client POSTs the JSON snapshot to /api/support-reports (no auth
 * required — IP rate-limited), the server stores it and returns a
 * short ticket code (e.g. "K7FQ2H") that the user can read out to
 * support. Support then opens /admin/support-reports, looks the ticket
 * up, and sees the entire device + app + audio + network state from
 * the moment the user noticed the bug.
 *
 * The snapshot is stored as raw JSONB so we can evolve the diagnostic
 * shape without ever needing a migration: any new field the client
 * starts sending immediately becomes searchable in the admin UI.
 */
export const supportReports = pgTable("support_reports", {
  id: serial("id").primaryKey(),
  ticketCode: varchar("ticket_code", { length: 12 }).notNull().unique(),
  supportSessionId: text("support_session_id"),
  userId: integer("user_id").references(() => users.id),
  snapshot: jsonb("snapshot").notNull(),
  redacted: boolean("redacted").default(false).notNull(),
  userNote: text("user_note"),
  userAgent: text("user_agent"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  createdAtIdx: index("support_reports_created_at_idx").on(table.createdAt),
}));

export type SupportReport = typeof supportReports.$inferSelect;
export type NewSupportReport = typeof supportReports.$inferInsert;
