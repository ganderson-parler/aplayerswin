import { pgTable, serial, text, timestamp, integer, jsonb, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { users } from "./users";

export const conversations = pgTable("conversations", {
  id: text("id").primaryKey(),
  type: text("type").notNull(), // 'dm' or 'group'
  name: text("name"), // group name (NULL for DMs)
  createdBy: integer("created_by").references(() => users.id),
  lastMessageAt: timestamp("last_message_at"),
  lastMessagePreview: text("last_message_preview"),
  messageCount: integer("message_count").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const conversationParticipants = pgTable("conversation_participants", {
  id: serial("id").primaryKey(),
  conversationId: text("conversation_id").references(() => conversations.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  role: text("role").default("member"), // 'owner', 'admin', 'member'
  lastReadAt: timestamp("last_read_at"),
  isPinned: boolean("is_pinned").default(false).notNull(),
  isMuted: boolean("is_muted").default(false).notNull(),
  isArchived: boolean("is_archived").default(false).notNull(),
  joinedAt: timestamp("joined_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("conversation_participants_unique").on(table.conversationId, table.userId),
]);

export const messages = pgTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").references(() => conversations.id).notNull(),
  senderId: integer("sender_id").references(() => users.id).notNull(),
  content: text("content"),
  type: text("type").default("text").notNull(), // 'text', 'image', 'video', 'voice', 'file', 'share', 'system'
  mediaUrl: text("media_url"),
  parentMessageId: text("parent_message_id"), // thread parent (self-ref)
  quotedMessageId: text("quoted_message_id"), // inline reply quote (self-ref)
  shareRef: jsonb("share_ref"), // { kind: 'feed_post' | 'past_stream' | 'member_profile' | 'course' | 'lesson', id: string|number, snapshot: {...} }
  replyCount: integer("reply_count").default(0).notNull(),
  reactions: jsonb("reactions").default({}).notNull(), // { "👍": [1, 2], "❤️": [3] }
  isPinnedInConversation: boolean("is_pinned_in_conversation").default(false).notNull(),
  pinnedAt: timestamp("pinned_at"),
  pinnedBy: integer("pinned_by").references(() => users.id),
  editedAt: timestamp("edited_at"),
  deletedAt: timestamp("deleted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("messages_pinned_idx").on(table.conversationId, table.isPinnedInConversation),
]);

export const messageMentions = pgTable("message_mentions", {
  id: serial("id").primaryKey(),
  messageId: text("message_id").references(() => messages.id, { onDelete: "cascade" }).notNull(),
  conversationId: text("conversation_id").references(() => conversations.id).notNull(),
  mentionedUserId: integer("mentioned_user_id").references(() => users.id).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("message_mentions_unique").on(table.messageId, table.mentionedUserId),
  index("message_mentions_user_idx").on(table.mentionedUserId, table.conversationId),
]);

export type Conversation = typeof conversations.$inferSelect;
export type ConversationParticipant = typeof conversationParticipants.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type MessageMention = typeof messageMentions.$inferSelect;
