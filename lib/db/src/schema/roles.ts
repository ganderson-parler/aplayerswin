import { pgTable, serial, text, boolean, timestamp, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

export const memberRoles = pgTable("member_roles", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").unique(),
  type: text("type").notNull(),
  capabilities: text("capabilities").array(),
  color: text("color"),
  isDefault: boolean("is_default").default(false).notNull(),
  autoAssignOnPurchase: boolean("auto_assign_on_purchase").default(false),
  purchaseProductIds: text("purchase_product_ids").array(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const userRoleAssignments = pgTable("user_role_assignments", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  roleId: integer("role_id").references(() => memberRoles.id).notNull(),
  assignedBy: text("assigned_by").notNull(),
  assignedByUserId: integer("assigned_by_user_id").references(() => users.id),
  expiresAt: timestamp("expires_at"),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("user_role_unique_active").on(table.userId, table.roleId),
]);

export const roleAuditLog = pgTable("role_audit_log", {
  id: serial("id").primaryKey(),
  roleId: integer("role_id").references(() => memberRoles.id),
  userId: integer("user_id").references(() => users.id),
  action: text("action").notNull(),
  performedBy: integer("performed_by").references(() => users.id),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type MemberRole = typeof memberRoles.$inferSelect;
export type UserRoleAssignment = typeof userRoleAssignments.$inferSelect;
export type RoleAuditLogEntry = typeof roleAuditLog.$inferSelect;
