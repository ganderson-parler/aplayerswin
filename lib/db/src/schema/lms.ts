import { pgTable, serial, text, boolean, timestamp, integer, jsonb, uniqueIndex, real } from "drizzle-orm/pg-core";
import { users } from "./users";
import { topics } from "./feed";
import { cards } from "./feed";

export const enrollments = pgTable("enrollments", {
  id: text("id").primaryKey(),
  courseId: text("course_id").references(() => topics.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  status: text("status").default("active").notNull(),
  progress: real("progress").default(0).notNull(),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("enrollments_course_user_unique").on(table.courseId, table.userId),
]);

export const lessonProgress = pgTable("lesson_progress", {
  id: serial("id").primaryKey(),
  enrollmentId: text("enrollment_id").references(() => enrollments.id).notNull(),
  lessonId: text("lesson_id").references(() => cards.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  status: text("status").default("not_started").notNull(),
  timeSpent: integer("time_spent").default(0).notNull(),
  completedVia: text("completed_via"),
  completedAt: timestamp("completed_at"),
  updatedAt: timestamp("updated_at"),
});

export const quizzes = pgTable("quizzes", {
  id: text("id").primaryKey(),
  lessonId: text("lesson_id").references(() => cards.id).notNull(),
  title: text("title").notNull(),
  description: text("description"),
  passingScore: integer("passing_score").default(70).notNull(),
  maxAttempts: integer("max_attempts").default(3).notNull(),
  timeLimitMinutes: integer("time_limit_minutes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const quizQuestions = pgTable("quiz_questions", {
  id: text("id").primaryKey(),
  quizId: text("quiz_id").references(() => quizzes.id).notNull(),
  type: text("type").notNull(),
  question: text("question").notNull(),
  options: jsonb("options"),
  correctAnswer: text("correct_answer").notNull(),
  points: integer("points").default(1).notNull(),
  orderIndex: integer("order_index").notNull(),
});

export const quizAttempts = pgTable("quiz_attempts", {
  id: text("id").primaryKey(),
  quizId: text("quiz_id").references(() => quizzes.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  answers: jsonb("answers").notNull(),
  score: real("score").notNull(),
  passed: boolean("passed").notNull(),
  startedAt: timestamp("started_at").notNull(),
  completedAt: timestamp("completed_at").notNull(),
});

export const certificates = pgTable("certificates", {
  id: text("id").primaryKey(),
  enrollmentId: text("enrollment_id").references(() => enrollments.id).notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  courseId: text("course_id").references(() => topics.id).notNull(),
  certificateNumber: text("certificate_number").unique().notNull(),
  issuedAt: timestamp("issued_at").defaultNow().notNull(),
});

export type Enrollment = typeof enrollments.$inferSelect;
export type LessonProgress = typeof lessonProgress.$inferSelect;
export type Quiz = typeof quizzes.$inferSelect;
export type QuizQuestion = typeof quizQuestions.$inferSelect;
export type QuizAttempt = typeof quizAttempts.$inferSelect;
export type Certificate = typeof certificates.$inferSelect;
