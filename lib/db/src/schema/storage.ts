import { pgTable, serial, text, integer, timestamp, index } from "drizzle-orm/pg-core";
import { users } from "./users";

export const privateObjectUploads = pgTable("private_object_uploads", {
  id: serial("id").primaryKey(),
  objectPath: text("object_path").notNull().unique(),
  uploadedByUserId: integer("uploaded_by_user_id").references(() => users.id).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("private_object_uploads_path_idx").on(table.objectPath),
  index("private_object_uploads_user_idx").on(table.uploadedByUserId),
]);

export type PrivateObjectUpload = typeof privateObjectUploads.$inferSelect;
