import { pgTable, serial, text, boolean, timestamp, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./users";

export const topics = pgTable("topics", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").unique(),
  description: text("description"),
  type: text("type").notNull().default("general"),
  privacy: text("privacy").default("public"),
  postingRoleIds: integer("posting_role_ids").array(),
  metadata: jsonb("metadata"),
  memberCount: integer("member_count").default(0),
  createdBy: integer("created_by").references(() => users.id),
  isActive: boolean("is_active").default(true).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const topicMemberships = pgTable("topic_memberships", {
  id: serial("id").primaryKey(),
  topicId: text("topic_id").references(() => topics.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  role: text("role").default("member"),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("topic_memberships_unique").on(table.topicId, table.userId),
]);

export const cards = pgTable("cards", {
  id: text("id").primaryKey(),
  topicId: text("topic_id").references(() => topics.id).notNull(),
  authorId: integer("author_id").references(() => users.id).notNull(),
  type: text("type").notNull(),
  title: text("title"),
  content: text("content"),
  mediaUrls: text("media_urls").array(),
  visibility: text("visibility").default("members"),
  status: text("status").default("draft").notNull(),
  metadata: jsonb("metadata"),
  likeCount: integer("like_count").default(0).notNull(),
  commentCount: integer("comment_count").default(0).notNull(),
  shareCount: integer("share_count").default(0).notNull(),
  viewCount: integer("view_count").default(0).notNull(),
  rankScore: integer("rank_score").default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at"),
});

export const cardComments = pgTable("card_comments", {
  id: serial("id").primaryKey(),
  cardId: text("card_id").references(() => cards.id).notNull(),
  authorId: integer("author_id").references(() => users.id).notNull(),
  content: text("content").notNull(),
  parentCommentId: integer("parent_comment_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at"),
  deletedAt: timestamp("deleted_at"),
  deletedBy: integer("deleted_by").references(() => users.id, { onDelete: "set null" }),
});

export const cardInteractions = pgTable("card_interactions", {
  id: serial("id").primaryKey(),
  cardId: text("card_id").references(() => cards.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  type: text("type").notNull(),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("card_interactions_unique").on(table.cardId, table.userId, table.type),
]);

export const userNotifications = pgTable("user_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  type: text("type").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  relatedId: text("related_id"),
  relatedType: text("related_type"),
  actorId: integer("actor_id").references(() => users.id),
  isRead: boolean("is_read").default(false).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type Topic = typeof topics.$inferSelect;
export type Card = typeof cards.$inferSelect;
export type CardComment = typeof cardComments.$inferSelect;
export type CardInteraction = typeof cardInteractions.$inferSelect;
