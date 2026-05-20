import { pgTable, serial, text, integer, timestamp, boolean, jsonb } from "drizzle-orm/pg-core";
import { users } from "./users";

export const aiAgentTemplates = pgTable("ai_agent_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  capabilities: text("capabilities").array(),
  defaultSystemPrompt: text("default_system_prompt"),
  isSystem: boolean("is_system").default(false).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const aiAgents = pgTable("ai_agents", {
  id: text("id").primaryKey(),
  templateId: text("template_id").references(() => aiAgentTemplates.id).notNull(),
  name: text("name").notNull(),
  systemPrompt: text("system_prompt"),
  config: jsonb("config"),
  watchedTopicIds: text("watched_topic_ids").array(),
  status: text("status").default("active").notNull(),
  maxCardsPerDay: integer("max_cards_per_day").default(10).notNull(),
  cardsCreatedToday: integer("cards_created_today").default(0).notNull(),
  botUserId: integer("bot_user_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const aiAgentActivityLog = pgTable("ai_agent_activity_log", {
  id: serial("id").primaryKey(),
  agentId: text("agent_id").references(() => aiAgents.id).notNull(),
  action: text("action").notNull(),
  input: text("input"),
  output: text("output"),
  tokensUsed: integer("tokens_used"),
  durationMs: integer("duration_ms"),
  success: boolean("success").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type AiAgentTemplate = typeof aiAgentTemplates.$inferSelect;
export type AiAgent = typeof aiAgents.$inferSelect;
export type AiAgentActivityLog = typeof aiAgentActivityLog.$inferSelect;
