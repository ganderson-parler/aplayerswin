import { pgTable, serial, text, integer, timestamp, jsonb, customType, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { cards } from "./feed";
import { users } from "./users";

const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

export const streamSessions = pgTable(
  "stream_sessions",
  {
    id: serial("id").primaryKey(),
    cardId: text("card_id").references(() => cards.id),
    startedBy: integer("started_by").references(() => users.id).notNull(),
    viewerCount: integer("viewer_count").default(0).notNull(),
    peakViewers: integer("peak_viewers").default(0).notNull(),
    recordingUrl: text("recording_url"),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    endedAt: timestamp("ended_at"),
    endedBy: text("ended_by"),
    breakoutCount: integer("breakout_count").default(0).notNull(),
    summaryText: text("summary_text"),
    keyTopics: text("key_topics").array(),
    actionItems: text("action_items").array(),
    transcriptUrl: text("transcript_url"),
    // Task #273: full transcript text fetched from `transcriptUrl` when the
    // 100ms post-call AI lands. Stored verbatim so the search trigger can
    // index every word, and the Past Streams UI can render the full
    // transcript panel without an additional network round-trip.
    transcriptText: text("transcript_text"),
    hmsSessionId: text("hms_session_id"),
    // Postgres tsvector column kept in sync by the
    // `stream_sessions_search_vector_trg` BEFORE INSERT/UPDATE trigger
    // over summary_text + key_topics + action_items + transcript_text.
    // Backed by a GIN
    // index for sub-millisecond lookups. We use a trigger rather than a
    // GENERATED column because Postgres' to_tsvector is STABLE (not
    // IMMUTABLE), which generated-column expressions disallow. The
    // recording title lives on the joined `cards` row and is OR-matched
    // separately at query time.
    searchVector: tsvector("search_vector"),
  },
  (t) => ({
    searchVectorIdx: index("stream_sessions_search_vector_idx").using("gin", t.searchVector),
  }),
);

export type StreamSession = typeof streamSessions.$inferSelect;
export type StreamEndedBy = "host" | "admin" | "webhook" | "reaper" | "stale_4h";

export interface BreakoutAssignments {
  groups: Record<string, string[]>;
  userGroupMap: Record<string, number>;
}

export const breakoutSessions = pgTable("breakout_sessions", {
  id: serial("id").primaryKey(),
  streamSessionId: integer("stream_session_id").references(() => streamSessions.id).notNull(),
  groupCount: integer("group_count").notNull(),
  assignments: jsonb("assignments").$type<BreakoutAssignments>().default({ groups: {}, userGroupMap: {} }),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  endedAt: timestamp("ended_at"),
});

export type BreakoutSession = typeof breakoutSessions.$inferSelect;
