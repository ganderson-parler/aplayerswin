import { Router, type IRouter } from "express";
import { eq, desc, and, sql, asc, count } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  topics, cards, users,
  enrollments, lessonProgress, quizzes, quizQuestions, quizAttempts, certificates,
} from "@workspace/db/schema";
import { requireAuth, optionalAuth, requireRole } from "../shared/auth";
import { buildPlanGateMap, getUserActivePlanIds, hasAccessToGatedContent, getPlanNamesForIds } from "../shared/plan-gate";
import { getUserComplimentaryAccess } from "../shared/content-gate";
import { ok, error, generateId, slugify } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { z } from "zod";
import { sanitizeHtml } from "../lib/sanitize";
import { createNotification } from "../shared/notifications";

const router: IRouter = Router();

const createCourseSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).default("members"),
  releaseMode: z.enum(["all_at_once", "lesson_by_completion", "time_drip"]).default("all_at_once"),
  dripIntervalDays: z.number().int().min(1).optional(),
});

const updateCourseSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).optional(),
  releaseMode: z.enum(["all_at_once", "lesson_by_completion", "time_drip"]).optional(),
  dripIntervalDays: z.number().int().min(1).optional(),
});

const createLessonSchema = z.object({
  title: z.string().min(1).max(300),
  content: z.string().optional(),
  mediaUrls: z.array(z.string()).optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).default("members"),
});

const updateLessonSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  content: z.string().optional(),
  mediaUrls: z.array(z.string()).optional(),
  visibility: z.enum(["public", "members", "paid", "private"]).optional(),
  status: z.enum(["draft", "published"]).optional(),
});

const reorderSchema = z.object({
  lessonIds: z.array(z.string()).min(1),
});

const createQuizSchema = z.object({
  lessonId: z.string().min(1),
  title: z.string().min(1).max(300),
  description: z.string().optional(),
  passingScore: z.number().int().min(1).max(100).default(70),
  maxAttempts: z.number().int().min(0).default(3),
  timeLimitMinutes: z.number().int().min(1).optional(),
});

const updateQuizSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().optional(),
  passingScore: z.number().int().min(1).max(100).optional(),
  maxAttempts: z.number().int().min(0).optional(),
  timeLimitMinutes: z.number().int().min(1).nullable().optional(),
});

const createQuestionSchema = z.object({
  type: z.enum(["multiple_choice", "true_false", "short_answer"]),
  question: z.string().min(1),
  options: z.any().optional(),
  correctAnswer: z.string().min(1),
  points: z.number().int().min(1).default(1),
  orderIndex: z.number().int().min(0),
});

const updateQuestionSchema = z.object({
  type: z.enum(["multiple_choice", "true_false", "short_answer"]).optional(),
  question: z.string().min(1).optional(),
  options: z.any().optional(),
  correctAnswer: z.string().min(1).optional(),
  points: z.number().int().min(1).optional(),
  orderIndex: z.number().int().min(0).optional(),
});

const submitQuizSchema = z.object({
  answers: z.record(z.string(), z.string()),
  startedAt: z.string(),
});

const recordTimeSchema = z.object({
  seconds: z.number().int().min(1),
});

// ============================================================
// ADMIN MANAGEMENT ROUTES — /lms/manage/*
// ============================================================

// POST /lms/manage/courses — create course
router.post("/lms/manage/courses", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createCourseSchema.safeParse(req.body);
  if (!parsed.success) return error(res, parsed.error.flatten().fieldErrors as unknown as string, 400);

  const { name, description, visibility, releaseMode, dripIntervalDays } = parsed.data;
  const id = generateId();
  const slug = slugify(name) + "-" + id.slice(0, 6);

  const metadata = {
    releaseMode,
    dripIntervalDays: releaseMode === "time_drip" ? (dripIntervalDays || 7) : undefined,
  };

  const [course] = await db.insert(topics).values({
    id,
    name,
    slug,
    description: description || null,
    type: "course",
    privacy: visibility === "public" ? "public" : "private",
    metadata,
    createdBy: req.user!.userId,
  }).returning();

  return ok(res, { ...course, createdAt: course.createdAt.toISOString() }, 201);
});

// PATCH /lms/manage/courses/:courseId — update course
router.patch("/lms/manage/courses/:courseId", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateCourseSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db.select().from(topics)
    .where(and(eq(topics.id, req.params.courseId), eq(topics.type, "course")));
  if (!existing) return error(res, "Course not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.name) {
    updates.name = parsed.data.name;
    updates.slug = slugify(parsed.data.name) + "-" + existing.id.slice(0, 6);
  }
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;
  if (parsed.data.visibility) {
    updates.privacy = parsed.data.visibility === "public" ? "public" : "private";
  }

  const currentMeta = (existing.metadata as Record<string, unknown>) || {};
  if (parsed.data.releaseMode) currentMeta.releaseMode = parsed.data.releaseMode;
  if (parsed.data.dripIntervalDays) currentMeta.dripIntervalDays = parsed.data.dripIntervalDays;
  updates.metadata = currentMeta;

  const [updated] = await db.update(topics).set(updates).where(eq(topics.id, req.params.courseId)).returning();
  return ok(res, { ...updated, createdAt: updated.createdAt.toISOString() });
});

// DELETE /lms/manage/courses/:courseId — delete course (soft)
router.delete("/lms/manage/courses/:courseId", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db.select().from(topics)
    .where(and(eq(topics.id, req.params.courseId), eq(topics.type, "course")));
  if (!existing) return error(res, "Course not found", 404);

  await db.update(topics).set({ isActive: false }).where(eq(topics.id, req.params.courseId));
  return ok(res, { message: "Course deleted" });
});

// POST /lms/manage/courses/:courseId/lessons — add lesson
router.post("/lms/manage/courses/:courseId/lessons", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createLessonSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [course] = await db.select().from(topics)
    .where(and(eq(topics.id, req.params.courseId), eq(topics.type, "course"), eq(topics.isActive, true)));
  if (!course) return error(res, "Course not found", 404);

  const [maxOrder] = await db
    .select({ max: sql<number>`coalesce(max((${cards.metadata}->>'orderIndex')::int), -1)` })
    .from(cards)
    .where(and(eq(cards.topicId, req.params.courseId), eq(cards.type, "lesson")));

  const orderIndex = (maxOrder?.max ?? -1) + 1;
  const id = generateId();

  const [lesson] = await db.insert(cards).values({
    id,
    topicId: req.params.courseId,
    authorId: req.user!.userId,
    type: "lesson",
    title: parsed.data.title,
    content: parsed.data.content ? sanitizeHtml(parsed.data.content) : null,
    mediaUrls: parsed.data.mediaUrls || null,
    visibility: parsed.data.visibility,
    status: "published",
    metadata: { orderIndex },
  }).returning();

  return ok(res, { ...lesson, createdAt: lesson.createdAt.toISOString() }, 201);
});

// PATCH /lms/manage/lessons/:lessonId — update lesson
router.patch("/lms/manage/lessons/:lessonId", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateLessonSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db.select().from(cards)
    .where(and(eq(cards.id, req.params.lessonId), eq(cards.type, "lesson")));
  if (!existing) return error(res, "Lesson not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.title) updates.title = parsed.data.title;
  if (parsed.data.content !== undefined) updates.content = parsed.data.content ? sanitizeHtml(parsed.data.content) : parsed.data.content;
  if (parsed.data.mediaUrls) updates.mediaUrls = parsed.data.mediaUrls;
  if (parsed.data.visibility) updates.visibility = parsed.data.visibility;
  if (parsed.data.status) updates.status = parsed.data.status;
  updates.updatedAt = new Date();

  const [updated] = await db.update(cards).set(updates).where(eq(cards.id, req.params.lessonId)).returning();
  return ok(res, { ...updated, createdAt: updated.createdAt.toISOString(), updatedAt: updated.updatedAt?.toISOString() || null });
});

// DELETE /lms/manage/lessons/:lessonId — delete lesson
router.delete("/lms/manage/lessons/:lessonId", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db.select().from(cards)
    .where(and(eq(cards.id, req.params.lessonId), eq(cards.type, "lesson")));
  if (!existing) return error(res, "Lesson not found", 404);

  await db.update(cards).set({ status: "deleted" }).where(eq(cards.id, req.params.lessonId));
  return ok(res, { message: "Lesson deleted" });
});

// POST /lms/manage/courses/:courseId/reorder — reorder lessons
router.post("/lms/manage/courses/:courseId/reorder", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = reorderSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { lessonIds } = parsed.data;

  for (let i = 0; i < lessonIds.length; i++) {
    const [lesson] = await db.select().from(cards)
      .where(and(eq(cards.id, lessonIds[i]), eq(cards.topicId, req.params.courseId), eq(cards.type, "lesson")));
    if (!lesson) continue;

    const currentMeta = (lesson.metadata as Record<string, unknown>) || {};
    currentMeta.orderIndex = i;
    await db.update(cards).set({ metadata: currentMeta }).where(eq(cards.id, lessonIds[i]));
  }

  return ok(res, { message: "Lessons reordered" });
});

// GET /lms/manage/courses/:courseId/students — enrolled students with progress
router.get("/lms/manage/courses/:courseId/students", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>, 20);

  const conditions = [eq(enrollments.courseId, req.params.courseId)];
  if (cursor) {
    conditions.push(sql`${enrollments.createdAt} < ${new Date(cursor)}`);
  }

  const rows = await db
    .select({
      enrollment: enrollments,
      username: users.username,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
    })
    .from(enrollments)
    .innerJoin(users, eq(enrollments.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(enrollments.createdAt))
    .limit(limit + 1);

  const paginated = buildPaginatedResponse(rows, limit, (r) => r.enrollment.createdAt.toISOString());

  const enriched = paginated.data.map((r) => ({
    ...r.enrollment,
    createdAt: r.enrollment.createdAt.toISOString(),
    completedAt: r.enrollment.completedAt?.toISOString() || null,
    user: { username: r.username, firstName: r.firstName, lastName: r.lastName, email: r.email },
  }));

  return res.json({ data: enriched, nextCursor: paginated.nextCursor, hasMore: paginated.hasMore });
});

// POST /lms/manage/quizzes — create quiz
router.post("/lms/manage/quizzes", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createQuizSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [lesson] = await db.select().from(cards)
    .where(and(eq(cards.id, parsed.data.lessonId), eq(cards.type, "lesson")));
  if (!lesson) return error(res, "Lesson not found", 404);

  const [existingQuiz] = await db.select().from(quizzes)
    .where(eq(quizzes.lessonId, parsed.data.lessonId));
  if (existingQuiz) return error(res, "Lesson already has a quiz", 409);

  const id = generateId();
  const [quiz] = await db.insert(quizzes).values({
    id,
    lessonId: parsed.data.lessonId,
    title: parsed.data.title,
    description: parsed.data.description || null,
    passingScore: parsed.data.passingScore,
    maxAttempts: parsed.data.maxAttempts,
    timeLimitMinutes: parsed.data.timeLimitMinutes || null,
  }).returning();

  return ok(res, { ...quiz, createdAt: quiz.createdAt.toISOString() }, 201);
});

// PATCH /lms/manage/quizzes/:quizId — update quiz
router.patch("/lms/manage/quizzes/:quizId", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateQuizSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db.select().from(quizzes).where(eq(quizzes.id, req.params.quizId));
  if (!existing) return error(res, "Quiz not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.title) updates.title = parsed.data.title;
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;
  if (parsed.data.passingScore) updates.passingScore = parsed.data.passingScore;
  if (parsed.data.maxAttempts !== undefined) updates.maxAttempts = parsed.data.maxAttempts;
  if (parsed.data.timeLimitMinutes !== undefined) updates.timeLimitMinutes = parsed.data.timeLimitMinutes;

  const [updated] = await db.update(quizzes).set(updates).where(eq(quizzes.id, req.params.quizId)).returning();
  return ok(res, { ...updated, createdAt: updated.createdAt.toISOString() });
});

// DELETE /lms/manage/quizzes/:quizId — delete quiz
router.delete("/lms/manage/quizzes/:quizId", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db.select().from(quizzes).where(eq(quizzes.id, req.params.quizId));
  if (!existing) return error(res, "Quiz not found", 404);

  await db.delete(quizAttempts).where(eq(quizAttempts.quizId, req.params.quizId));
  await db.delete(quizQuestions).where(eq(quizQuestions.quizId, req.params.quizId));
  await db.delete(quizzes).where(eq(quizzes.id, req.params.quizId));
  return ok(res, { message: "Quiz deleted" });
});

// GET /lms/manage/quizzes/:quizId/questions — list questions (with answers)
router.get("/lms/manage/quizzes/:quizId/questions", requireAuth, requireRole("admin"), async (req, res) => {
  const rows = await db.select().from(quizQuestions)
    .where(eq(quizQuestions.quizId, req.params.quizId))
    .orderBy(asc(quizQuestions.orderIndex));

  return ok(res, rows);
});

// POST /lms/manage/quizzes/:quizId/questions — add question
router.post("/lms/manage/quizzes/:quizId/questions", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createQuestionSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [quiz] = await db.select().from(quizzes).where(eq(quizzes.id, req.params.quizId));
  if (!quiz) return error(res, "Quiz not found", 404);

  const id = generateId();
  const [question] = await db.insert(quizQuestions).values({
    id,
    quizId: req.params.quizId,
    type: parsed.data.type,
    question: parsed.data.question,
    options: parsed.data.options || null,
    correctAnswer: parsed.data.correctAnswer,
    points: parsed.data.points,
    orderIndex: parsed.data.orderIndex,
  }).returning();

  return ok(res, question, 201);
});

// PATCH /lms/manage/questions/:questionId — update question
router.patch("/lms/manage/questions/:questionId", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateQuestionSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db.select().from(quizQuestions).where(eq(quizQuestions.id, req.params.questionId));
  if (!existing) return error(res, "Question not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.type) updates.type = parsed.data.type;
  if (parsed.data.question) updates.question = parsed.data.question;
  if (parsed.data.options !== undefined) updates.options = parsed.data.options;
  if (parsed.data.correctAnswer) updates.correctAnswer = parsed.data.correctAnswer;
  if (parsed.data.points) updates.points = parsed.data.points;
  if (parsed.data.orderIndex !== undefined) updates.orderIndex = parsed.data.orderIndex;

  const [updated] = await db.update(quizQuestions).set(updates).where(eq(quizQuestions.id, req.params.questionId)).returning();
  return ok(res, updated);
});

// DELETE /lms/manage/questions/:questionId — delete question
router.delete("/lms/manage/questions/:questionId", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db.select().from(quizQuestions).where(eq(quizQuestions.id, req.params.questionId));
  if (!existing) return error(res, "Question not found", 404);

  await db.delete(quizQuestions).where(eq(quizQuestions.id, req.params.questionId));
  return ok(res, { message: "Question deleted" });
});


// ============================================================
// PUBLIC / MEMBER ROUTES — /lms/*
// ============================================================

// GET /lms/courses/count — lightweight check for active course existence
router.get("/lms/courses/count", async (_req, res) => {
  const [result] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(topics)
    .where(and(eq(topics.type, "course"), eq(topics.isActive, true)));
  return ok(res, { count: result?.count || 0 });
});

// GET /lms/courses — list courses (with enrollment status if logged in)
router.get("/lms/courses", optionalAuth, async (req, res) => {
  const userId = req.user?.userId;
  const isAdmin = req.user?.role === "admin";
  const gateMap = await buildPlanGateMap();
  const userPlanIds = userId ? await getUserActivePlanIds(userId) : new Set<number>();
  const hasComplimentary = userId ? await getUserComplimentaryAccess(userId) : false;

  const rows = await db
    .select()
    .from(topics)
    .where(and(eq(topics.type, "course"), eq(topics.isActive, true)))
    .orderBy(desc(topics.createdAt));

  const coursesWithStats = await Promise.all(
    rows.map(async (course) => {
      const [lessonCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(cards)
        .where(and(
          eq(cards.topicId, course.id),
          eq(cards.type, "lesson"),
          sql`${cards.status} != 'deleted'`
        ));

      const [enrollmentCount] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(enrollments)
        .where(eq(enrollments.courseId, course.id));

      let enrollment = null;
      if (userId) {
        const [e] = await db.select().from(enrollments)
          .where(and(eq(enrollments.courseId, course.id), eq(enrollments.userId, userId)));
        if (e) {
          enrollment = { ...e, createdAt: e.createdAt.toISOString(), completedAt: e.completedAt?.toISOString() || null };
        }
      }

      const coursePlanIds = gateMap.courseToPlans.get(course.id);
      const courseHasAccess = hasAccessToGatedContent(coursePlanIds, userPlanIds, isAdmin, hasComplimentary);
      const requiredPlanNames = coursePlanIds && coursePlanIds.length > 0 && !courseHasAccess
        ? await getPlanNamesForIds(coursePlanIds)
        : [];

      return {
        ...course,
        createdAt: course.createdAt.toISOString(),
        lessonCount: lessonCount?.count || 0,
        enrollmentCount: enrollmentCount?.count || 0,
        enrollment,
        isGated: !courseHasAccess,
        requiredPlanNames,
      };
    })
  );

  return ok(res, coursesWithStats);
});

// GET /lms/courses/:courseId — course detail with lessons, enrollment, stats
router.get("/lms/courses/:courseId", optionalAuth, async (req, res) => {
  const userId = req.user?.userId;
  const courseId = req.params.courseId;

  const [course] = await db.select().from(topics)
    .where(and(eq(topics.id, courseId), eq(topics.type, "course"), eq(topics.isActive, true)));
  if (!course) return error(res, "Course not found", 404);

  const lessons = await db.select().from(cards)
    .where(and(eq(cards.topicId, courseId), eq(cards.type, "lesson"), sql`${cards.status} != 'deleted'`))
    .orderBy(sql`(${cards.metadata}->>'orderIndex')::int ASC`);

  const [enrollmentCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(enrollments)
    .where(eq(enrollments.courseId, courseId));

  let enrollment = null;
  let lessonProgressMap: Record<string, typeof lessonProgress.$inferSelect> = {};
  if (userId) {
    const [e] = await db.select().from(enrollments)
      .where(and(eq(enrollments.courseId, courseId), eq(enrollments.userId, userId)));
    if (e) {
      enrollment = { ...e, createdAt: e.createdAt.toISOString(), completedAt: e.completedAt?.toISOString() || null };

      const progressRows = await db.select().from(lessonProgress)
        .where(eq(lessonProgress.enrollmentId, e.id));
      for (const p of progressRows) {
        lessonProgressMap[p.lessonId] = p;
      }
    }
  }

  const courseMeta = (course.metadata as Record<string, unknown>) || {};
  const releaseMode = (courseMeta.releaseMode as string) || "all_at_once";
  const dripIntervalDays = (courseMeta.dripIntervalDays as number) || 7;

  const enrichedLessons = lessons.map((lesson, index) => {
    const progress = lessonProgressMap[lesson.id] || null;
    let isLocked = false;

    if (enrollment && releaseMode === "lesson_by_completion" && index > 0) {
      const prevLesson = lessons[index - 1];
      const prevProgress = lessonProgressMap[prevLesson.id];
      if (!prevProgress || prevProgress.status !== "completed") {
        isLocked = true;
      }
    }

    if (enrollment && releaseMode === "time_drip" && index > 0) {
      const enrollDate = new Date(enrollment.createdAt);
      const unlockDate = new Date(enrollDate.getTime() + index * dripIntervalDays * 24 * 60 * 60 * 1000);
      if (new Date() < unlockDate) {
        isLocked = true;
      }
    }

    const quiz_exists = false;

    return {
      ...lesson,
      createdAt: lesson.createdAt.toISOString(),
      updatedAt: lesson.updatedAt?.toISOString() || null,
      progress: progress ? {
        status: progress.status,
        timeSpent: progress.timeSpent,
        completedAt: progress.completedAt?.toISOString() || null,
        completedVia: progress.completedVia,
      } : null,
      isLocked,
    };
  });

  const quizIds = await db.select({ id: quizzes.id, lessonId: quizzes.lessonId })
    .from(quizzes)
    .where(sql`${quizzes.lessonId} IN (${sql.join(lessons.map(l => sql`${l.id}`), sql`, `)})`);
  const quizByLesson: Record<string, string> = {};
  for (const q of quizIds) {
    quizByLesson[q.lessonId] = q.id;
  }

  const lessonsWithQuiz = enrichedLessons.map(l => ({
    ...l,
    quizId: quizByLesson[l.id] || null,
  }));

  return ok(res, {
    ...course,
    createdAt: course.createdAt.toISOString(),
    releaseMode,
    dripIntervalDays: releaseMode === "time_drip" ? dripIntervalDays : undefined,
    lessons: lessonsWithQuiz,
    lessonCount: lessons.length,
    enrollmentCount: enrollmentCount?.count || 0,
    enrollment,
  });
});

// POST /lms/courses/:courseId/enroll — enroll in a course
router.post("/lms/courses/:courseId/enroll", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const courseId = req.params.courseId;
  const isAdmin = req.user!.role === "admin";

  const [course] = await db.select().from(topics)
    .where(and(eq(topics.id, courseId), eq(topics.type, "course"), eq(topics.isActive, true)));
  if (!course) return error(res, "Course not found", 404);

  const gateMap = await buildPlanGateMap();
  const coursePlanIds = gateMap.courseToPlans.get(courseId);
  if (coursePlanIds && coursePlanIds.length > 0) {
    const userPlanIds = await getUserActivePlanIds(userId);
    const hasComplimentaryEnroll = await getUserComplimentaryAccess(userId);
    if (!hasAccessToGatedContent(coursePlanIds, userPlanIds, isAdmin, hasComplimentaryEnroll)) {
      const planNames = await getPlanNamesForIds(coursePlanIds);
      return error(res, `This course requires a subscription: ${planNames.join(" or ")}`, 403);
    }
  }

  const [existing] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, courseId), eq(enrollments.userId, userId)));
  if (existing) return error(res, "Already enrolled", 409);

  const id = generateId();
  const [enrollment] = await db.insert(enrollments).values({
    id,
    courseId,
    userId,
  }).returning();

  await db.update(topics)
    .set({ memberCount: sql`${topics.memberCount} + 1` })
    .where(eq(topics.id, courseId));

  createNotification({
    userId,
    type: "course_enrolled",
    title: `Enrolled in ${course.name}`,
    body: `You have been enrolled in the course "${course.name}". Start learning!`,
    relatedId: courseId,
    relatedType: "course",
  }).catch(() => {});

  return ok(res, { ...enrollment, createdAt: enrollment.createdAt.toISOString(), completedAt: null }, 201);
});

// POST /lms/courses/:courseId/unenroll — unenroll from a course
router.post("/lms/courses/:courseId/unenroll", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const courseId = req.params.courseId;

  const [enrollment] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, courseId), eq(enrollments.userId, userId)));
  if (!enrollment) return error(res, "Not enrolled", 404);

  await db.delete(lessonProgress).where(eq(lessonProgress.enrollmentId, enrollment.id));
  await db.delete(enrollments).where(eq(enrollments.id, enrollment.id));

  await db.update(topics)
    .set({ memberCount: sql`GREATEST(${topics.memberCount} - 1, 0)` })
    .where(eq(topics.id, courseId));

  return ok(res, { message: "Unenrolled successfully" });
});

// POST /lms/lessons/:lessonId/start — start a lesson
router.post("/lms/lessons/:lessonId/start", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const lessonId = req.params.lessonId;

  const [lesson] = await db.select().from(cards)
    .where(and(eq(cards.id, lessonId), eq(cards.type, "lesson")));
  if (!lesson) return error(res, "Lesson not found", 404);

  const [enrollment] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, lesson.topicId), eq(enrollments.userId, userId)));
  if (!enrollment) return error(res, "Not enrolled in this course", 403);

  const [existing] = await db.select().from(lessonProgress)
    .where(and(eq(lessonProgress.enrollmentId, enrollment.id), eq(lessonProgress.lessonId, lessonId)));

  if (existing) {
    if (existing.status === "not_started") {
      const [updated] = await db.update(lessonProgress)
        .set({ status: "in_progress", updatedAt: new Date() })
        .where(eq(lessonProgress.id, existing.id))
        .returning();
      return ok(res, updated);
    }
    return ok(res, existing);
  }

  const [progress] = await db.insert(lessonProgress).values({
    enrollmentId: enrollment.id,
    lessonId,
    userId,
    status: "in_progress",
  }).returning();

  return ok(res, progress, 201);
});

// POST /lms/lessons/:lessonId/complete — complete a lesson
router.post("/lms/lessons/:lessonId/complete", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const lessonId = req.params.lessonId;

  const [lesson] = await db.select().from(cards)
    .where(and(eq(cards.id, lessonId), eq(cards.type, "lesson")));
  if (!lesson) return error(res, "Lesson not found", 404);

  const [enrollment] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, lesson.topicId), eq(enrollments.userId, userId)));
  if (!enrollment) return error(res, "Not enrolled in this course", 403);

  const [existing] = await db.select().from(lessonProgress)
    .where(and(eq(lessonProgress.enrollmentId, enrollment.id), eq(lessonProgress.lessonId, lessonId)));

  const now = new Date();
  let progress;

  if (existing) {
    if (existing.status === "completed") return ok(res, existing);

    [progress] = await db.update(lessonProgress)
      .set({ status: "completed", completedAt: now, completedVia: "view", updatedAt: now })
      .where(eq(lessonProgress.id, existing.id))
      .returning();
  } else {
    [progress] = await db.insert(lessonProgress).values({
      enrollmentId: enrollment.id,
      lessonId,
      userId,
      status: "completed",
      completedAt: now,
      completedVia: "view",
    }).returning();
  }

  await recalculateCourseProgress(enrollment.id, lesson.topicId, userId);

  return ok(res, progress);
});

// POST /lms/lessons/:lessonId/time — record time spent
router.post("/lms/lessons/:lessonId/time", requireAuth, async (req, res) => {
  const parsed = recordTimeSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const lessonId = req.params.lessonId;

  const [lesson] = await db.select().from(cards)
    .where(and(eq(cards.id, lessonId), eq(cards.type, "lesson")));
  if (!lesson) return error(res, "Lesson not found", 404);

  const [enrollment] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, lesson.topicId), eq(enrollments.userId, userId)));
  if (!enrollment) return error(res, "Not enrolled in this course", 403);

  const [existing] = await db.select().from(lessonProgress)
    .where(and(eq(lessonProgress.enrollmentId, enrollment.id), eq(lessonProgress.lessonId, lessonId)));

  if (existing) {
    await db.update(lessonProgress)
      .set({ timeSpent: sql`${lessonProgress.timeSpent} + ${parsed.data.seconds}`, updatedAt: new Date() })
      .where(eq(lessonProgress.id, existing.id));
  } else {
    await db.insert(lessonProgress).values({
      enrollmentId: enrollment.id,
      lessonId,
      userId,
      status: "in_progress",
      timeSpent: parsed.data.seconds,
    });
  }

  return ok(res, { success: true });
});

// GET /lms/quizzes/:quizId — get quiz with questions (answers hidden) + attempts
router.get("/lms/quizzes/:quizId", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const quizId = req.params.quizId;

  const [quiz] = await db.select().from(quizzes).where(eq(quizzes.id, quizId));
  if (!quiz) return error(res, "Quiz not found", 404);

  const questions = await db.select({
    id: quizQuestions.id,
    type: quizQuestions.type,
    question: quizQuestions.question,
    options: quizQuestions.options,
    points: quizQuestions.points,
    orderIndex: quizQuestions.orderIndex,
  }).from(quizQuestions)
    .where(eq(quizQuestions.quizId, quizId))
    .orderBy(asc(quizQuestions.orderIndex));

  const attempts = await db.select().from(quizAttempts)
    .where(and(eq(quizAttempts.quizId, quizId), eq(quizAttempts.userId, userId)))
    .orderBy(desc(quizAttempts.completedAt));

  return ok(res, {
    ...quiz,
    createdAt: quiz.createdAt.toISOString(),
    questions,
    attempts: attempts.map(a => ({
      ...a,
      startedAt: a.startedAt.toISOString(),
      completedAt: a.completedAt.toISOString(),
    })),
    attemptsUsed: attempts.length,
    canAttempt: quiz.maxAttempts === 0 || attempts.length < quiz.maxAttempts,
  });
});

// POST /lms/quizzes/:quizId/submit — submit quiz attempt
router.post("/lms/quizzes/:quizId/submit", requireAuth, async (req, res) => {
  const parsed = submitQuizSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const userId = req.user!.userId;
  const quizId = req.params.quizId;

  const [quiz] = await db.select().from(quizzes).where(eq(quizzes.id, quizId));
  if (!quiz) return error(res, "Quiz not found", 404);

  const existingAttempts = await db.select().from(quizAttempts)
    .where(and(eq(quizAttempts.quizId, quizId), eq(quizAttempts.userId, userId)));

  if (quiz.maxAttempts > 0 && existingAttempts.length >= quiz.maxAttempts) {
    return error(res, "Maximum attempts reached", 403);
  }

  const [lesson] = await db.select().from(cards)
    .where(and(eq(cards.id, quiz.lessonId), eq(cards.type, "lesson")));
  if (!lesson) return error(res, "Lesson not found", 404);

  const [enrollment] = await db.select().from(enrollments)
    .where(and(eq(enrollments.courseId, lesson.topicId), eq(enrollments.userId, userId)));
  if (!enrollment) return error(res, "Not enrolled in this course", 403);

  const questions = await db.select().from(quizQuestions)
    .where(eq(quizQuestions.quizId, quizId));

  let totalPoints = 0;
  let earnedPoints = 0;

  for (const q of questions) {
    totalPoints += q.points;
    const userAnswer = (parsed.data.answers[q.id] || "").trim().toLowerCase();
    const correct = q.correctAnswer.trim().toLowerCase();

    if (userAnswer === correct) {
      earnedPoints += q.points;
    }
  }

  const score = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 100 * 100) / 100 : 0;
  const passed = score >= quiz.passingScore;

  const id = generateId();
  const now = new Date();
  const [attempt] = await db.insert(quizAttempts).values({
    id,
    quizId,
    userId,
    answers: parsed.data.answers,
    score,
    passed,
    startedAt: new Date(parsed.data.startedAt),
    completedAt: now,
  }).returning();

  const [course] = await db.select().from(topics).where(eq(topics.id, lesson.topicId));

  createNotification({
    userId,
    type: "quiz_result",
    title: passed ? `Quiz Passed: ${quiz.title}` : `Quiz Result: ${quiz.title}`,
    body: `You scored ${score}% on "${quiz.title}". ${passed ? "Congratulations!" : `Passing score is ${quiz.passingScore}%.`}`,
    relatedId: quizId,
    relatedType: "quiz",
  }).catch(() => {});

  if (passed) {
    await db.update(lessonProgress)
      .set({ status: "completed", completedAt: now, completedVia: "quiz_pass", updatedAt: now })
      .where(and(eq(lessonProgress.enrollmentId, enrollment.id), eq(lessonProgress.lessonId, quiz.lessonId)));

    const [existingProgress] = await db.select().from(lessonProgress)
      .where(and(eq(lessonProgress.enrollmentId, enrollment.id), eq(lessonProgress.lessonId, quiz.lessonId)));

    if (!existingProgress) {
      await db.insert(lessonProgress).values({
        enrollmentId: enrollment.id,
        lessonId: quiz.lessonId,
        userId,
        status: "completed",
        completedAt: now,
        completedVia: "quiz_pass",
      });
    }

    await recalculateCourseProgress(enrollment.id, lesson.topicId, userId);
  }

  return ok(res, {
    ...attempt,
    startedAt: attempt.startedAt.toISOString(),
    completedAt: attempt.completedAt.toISOString(),
    earnedPoints,
    totalPoints,
  }, 201);
});

// GET /lms/certificates — list user's certificates
router.get("/lms/certificates", requireAuth, async (req, res) => {
  const userId = req.user!.userId;

  const rows = await db
    .select({
      certificate: certificates,
      courseName: topics.name,
    })
    .from(certificates)
    .innerJoin(topics, eq(certificates.courseId, topics.id))
    .where(eq(certificates.userId, userId))
    .orderBy(desc(certificates.issuedAt));

  const result = rows.map(r => ({
    ...r.certificate,
    issuedAt: r.certificate.issuedAt.toISOString(),
    courseName: r.courseName,
  }));

  return ok(res, result);
});

// GET /lms/certificates/:enrollmentId — get specific certificate
router.get("/lms/certificates/:enrollmentId", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const enrollmentId = req.params.enrollmentId;

  const [cert] = await db
    .select({
      certificate: certificates,
      courseName: topics.name,
      courseDescription: topics.description,
    })
    .from(certificates)
    .innerJoin(topics, eq(certificates.courseId, topics.id))
    .where(and(eq(certificates.enrollmentId, enrollmentId), eq(certificates.userId, userId)));

  if (!cert) return error(res, "Certificate not found", 404);

  const [user] = await db.select({
    username: users.username,
    firstName: users.firstName,
    lastName: users.lastName,
    email: users.email,
  }).from(users).where(eq(users.id, userId));

  return ok(res, {
    ...cert.certificate,
    issuedAt: cert.certificate.issuedAt.toISOString(),
    courseName: cert.courseName,
    courseDescription: cert.courseDescription,
    user,
  });
});


// ============================================================
// HELPER FUNCTIONS
// ============================================================

async function recalculateCourseProgress(enrollmentId: string, courseId: string, userId: number) {
  const allLessons = await db.select().from(cards)
    .where(and(eq(cards.topicId, courseId), eq(cards.type, "lesson"), sql`${cards.status} != 'deleted'`));

  if (allLessons.length === 0) return;

  const completedLessons = await db.select().from(lessonProgress)
    .where(and(eq(lessonProgress.enrollmentId, enrollmentId), eq(lessonProgress.status, "completed")));

  const progress = Math.round((completedLessons.length / allLessons.length) * 100 * 100) / 100;

  if (progress >= 100) {
    const now = new Date();
    await db.update(enrollments)
      .set({ progress: 100, status: "completed", completedAt: now })
      .where(eq(enrollments.id, enrollmentId));

    const [existingCert] = await db.select().from(certificates)
      .where(eq(certificates.enrollmentId, enrollmentId));

    if (!existingCert) {
      const year = now.getFullYear();
      const random = Math.random().toString(36).substring(2, 6).toUpperCase();
      const certificateNumber = `CERT-${year}-${random}`;

      const certId = generateId();
      await db.insert(certificates).values({
        id: certId,
        enrollmentId,
        userId,
        courseId,
        certificateNumber,
      });

      const [course] = await db.select().from(topics).where(eq(topics.id, courseId));

      createNotification({
        userId,
        type: "certificate",
        title: `Certificate Earned!`,
        body: `Congratulations! You've completed "${course?.name}" and earned a certificate.`,
        relatedId: enrollmentId,
        relatedType: "certificate",
      }).catch(() => {});
    }
  } else {
    await db.update(enrollments)
      .set({ progress })
      .where(eq(enrollments.id, enrollmentId));
  }
}

export default router;
