// Idempotent fixture script for the iOS pre-TestFlight smoke test (task-100).
//
// IMPORTANT — SAFETY:
//
// This script writes to whatever database `DATABASE_URL` points at. To
// prevent it from ever resetting credentials on real users in production,
// it is gated behind two locks that BOTH must be satisfied:
//   1. NODE_ENV must NOT be "production".
//   2. ALLOW_SMOKE_SEED must be set to "1".
//
// The fixtures it writes are dedicated smoke-only identities at the
// `lionsnotsheep.test` TLD (RFC 2606 reserved — never resolves anywhere)
// so they cannot collide with any real customer account, even by accident.
//
// Run with:
//   ALLOW_SMOKE_SEED=1 NODE_ENV=development pnpm --filter @workspace/db run seed:smoke
//
// Fixtures it guarantees (idempotent upsert; safe to re-run):
//   - Admin: smoke-admin@lionsnotsheep.test  / smoke!admin!2026  (Smoke Admin)
//   - Member: smoke-member@lionsnotsheep.test / smoke!member!2026 (Smoke Member)
//   - One DM between them, deterministic id "smoke_dm_admin_member".
//   - Course "Smoke Course" (topic id "smoke_course") with one published
//     lesson "Smoke Lesson" containing a sample <video>, and the smoke
//     member enrolled. Powers the Courses tab smoke check (task-102).
//   - One active stream session started by the smoke admin, deterministic
//     id-less (one row with endedAt=null). Powers the Live tab smoke
//     check (task-102) so the "A stream is live right now!" banner is
//     deterministic. Stream session is upserted/refreshed each run so
//     the stale-session reaper (>=4h with 0 viewers) cannot end it
//     between seed and test execution.
//   - Ensures app_settings.enabledSections has lms+streaming=true so the
//     Live and Courses tabs are visible to the test member. Does not
//     touch HMS credentials — those are environment-specific and must
//     be configured out-of-band on the smoke target.

import { db } from "./index";
import { users } from "./schema/users";
import { conversations, conversationParticipants, messages } from "./schema/messaging";
import { topics, cards } from "./schema/feed";
import { enrollments, lessonProgress } from "./schema/lms";
import { streamSessions, breakoutSessions } from "./schema/streaming";
import { appSettings } from "./schema/settings";
import bcrypt from "bcrypt";
import { nanoid } from "nanoid";
import { and, eq, isNull, sql } from "drizzle-orm";

const SMOKE_DM_ID = "smoke_dm_admin_member";
const SMOKE_DM_OPENING = "Welcome to the smoke-test thread. Reply here to verify the DM screen.";

const SMOKE_COURSE_ID = "smoke_course";
const SMOKE_LESSON_ID = "smoke_lesson_1";
const SMOKE_ENROLLMENT_ID = "smoke_enrollment_member";
// Public, broadly-cached sample MP4 used by countless test suites. The
// maestro flow only needs the player UI to mount; native playback uses
// the OS AVPlayer which is what we want to exercise for freeze regressions.
const SMOKE_LESSON_VIDEO_URL =
  "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4";
const SMOKE_LESSON_CONTENT = `<p>Smoke test lesson. The video below exercises the native player so we catch WebView freeze regressions on iOS.</p><video src="${SMOKE_LESSON_VIDEO_URL}" controls playsinline preload="metadata"></video>`;

const SMOKE_ADMIN = {
  email: "smoke-admin@lionsnotsheep.test",
  username: "smoke_admin",
  password: "smoke!admin!2026",
  firstName: "Smoke",
  lastName: "Admin",
} as const;

const SMOKE_MEMBER = {
  email: "smoke-member@lionsnotsheep.test",
  username: "smoke_member",
  password: "smoke!member!2026",
  firstName: "Smoke",
  lastName: "Member",
} as const;

function assertSafeEnvironment() {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "Refusing to run smoke fixture seed: NODE_ENV=production. " +
        "Smoke fixtures must never touch a production database.",
    );
    process.exit(2);
  }
  if (process.env.ALLOW_SMOKE_SEED !== "1") {
    console.error(
      "Refusing to run smoke fixture seed: ALLOW_SMOKE_SEED is not set to '1'. " +
        "This guard prevents accidental writes against shared databases. " +
        "Set ALLOW_SMOKE_SEED=1 in your local/CI environment to proceed.",
    );
    process.exit(2);
  }
  // Belt and suspenders: refuse if the smoke email TLD looks like a real one.
  if (!SMOKE_ADMIN.email.endsWith(".test") || !SMOKE_MEMBER.email.endsWith(".test")) {
    console.error("Smoke fixtures must use a `.test` TLD. Aborting.");
    process.exit(2);
  }
}

async function upsertUser(opts: {
  email: string;
  username: string;
  password: string;
  role: "admin" | "member";
  firstName: string;
  lastName: string;
}) {
  const email = opts.email.toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const passwordHash = await bcrypt.hash(opts.password, 10);
  if (existing) {
    await db
      .update(users)
      .set({
        username: opts.username,
        passwordHash,
        role: opts.role,
        firstName: opts.firstName,
        lastName: opts.lastName,
      })
      .where(eq(users.id, existing.id));
    return existing.id;
  }
  const [created] = await db
    .insert(users)
    .values({
      email,
      username: opts.username,
      passwordHash,
      role: opts.role,
      firstName: opts.firstName,
      lastName: opts.lastName,
    })
    .returning();
  return created.id;
}

async function ensureParticipant(conversationId: string, userId: number, role: string) {
  const [existing] = await db
    .select({ id: conversationParticipants.id })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    )
    .limit(1);
  if (existing) return;
  await db.insert(conversationParticipants).values({ conversationId, userId, role });
}

async function ensureCourseAndEnrollment(adminId: number, memberId: number) {
  // Course (topic of type "course"). Idempotent upsert by deterministic id.
  const [existingCourse] = await db
    .select()
    .from(topics)
    .where(eq(topics.id, SMOKE_COURSE_ID))
    .limit(1);
  if (existingCourse) {
    await db
      .update(topics)
      .set({
        name: "Smoke Course",
        slug: "smoke-course",
        description: "Deterministic course used by the iOS smoke flow (task-102).",
        type: "course",
        isActive: true,
      })
      .where(eq(topics.id, SMOKE_COURSE_ID));
  } else {
    await db.insert(topics).values({
      id: SMOKE_COURSE_ID,
      name: "Smoke Course",
      slug: "smoke-course",
      description: "Deterministic course used by the iOS smoke flow (task-102).",
      type: "course",
      isActive: true,
      createdBy: adminId,
    });
  }

  // Lesson (card of type "lesson"). Idempotent upsert by deterministic id.
  const [existingLesson] = await db
    .select()
    .from(cards)
    .where(eq(cards.id, SMOKE_LESSON_ID))
    .limit(1);
  if (existingLesson) {
    await db
      .update(cards)
      .set({
        topicId: SMOKE_COURSE_ID,
        authorId: adminId,
        type: "lesson",
        title: "Smoke Lesson",
        content: SMOKE_LESSON_CONTENT,
        status: "published",
        visibility: "members",
        metadata: { orderIndex: 0 },
      })
      .where(eq(cards.id, SMOKE_LESSON_ID));
  } else {
    await db.insert(cards).values({
      id: SMOKE_LESSON_ID,
      topicId: SMOKE_COURSE_ID,
      authorId: adminId,
      type: "lesson",
      title: "Smoke Lesson",
      content: SMOKE_LESSON_CONTENT,
      status: "published",
      visibility: "members",
      metadata: { orderIndex: 0 },
    });
  }

  // Enrollment for the smoke member. Idempotent by (courseId, userId)
  // unique index — but we keep our own deterministic id for traceability.
  // We also reset status/progress on every run so the lesson is always
  // in the "incomplete" state at test start. Otherwise a previous smoke
  // run that completed the lesson would hide the "Mark as Complete"
  // button and the maestro flow would fail non-deterministically.
  const [existingEnrollment] = await db
    .select()
    .from(enrollments)
    .where(
      and(
        eq(enrollments.courseId, SMOKE_COURSE_ID),
        eq(enrollments.userId, memberId),
      ),
    )
    .limit(1);
  let enrollmentId: string;
  if (existingEnrollment) {
    enrollmentId = existingEnrollment.id;
    await db
      .update(enrollments)
      .set({ status: "active", progress: 0, completedAt: null })
      .where(eq(enrollments.id, existingEnrollment.id));
  } else {
    enrollmentId = SMOKE_ENROLLMENT_ID;
    await db.insert(enrollments).values({
      id: SMOKE_ENROLLMENT_ID,
      courseId: SMOKE_COURSE_ID,
      userId: memberId,
      status: "active",
      progress: 0,
    });
  }

  // Wipe any prior lesson_progress for this enrollment + lesson so the
  // smoke run always starts from a clean "not_started" state.
  await db
    .delete(lessonProgress)
    .where(
      and(
        eq(lessonProgress.enrollmentId, enrollmentId),
        eq(lessonProgress.lessonId, SMOKE_LESSON_ID),
      ),
    );
}

async function ensureActiveStreamSession(adminId: number) {
  // The room-code endpoint picks any one open stream session, so on a
  // shared non-prod env an unrelated active stream could be served to
  // the smoke member instead of ours. To keep this deterministic we:
  //   1. Find the smoke admin's existing open session, if any, and
  //      refresh `startedAt` on it so the stale reaper (>=4h + 0
  //      viewers) cannot end it between seed and maestro execution.
  //      If none exists, create a new one owned by the smoke admin.
  //   2. End every OTHER open stream session that is not owned by the
  //      smoke admin, also closing any open breakout rooms attached
  //      to them. This is bounded to the non-prod smoke env by the
  //      ALLOW_SMOKE_SEED + NODE_ENV guards in assertSafeEnvironment.
  const now = new Date();

  const [smokeOpenSession] = await db
    .select()
    .from(streamSessions)
    .where(
      and(
        isNull(streamSessions.endedAt),
        eq(streamSessions.startedBy, adminId),
      ),
    )
    .limit(1);
  if (smokeOpenSession) {
    await db
      .update(streamSessions)
      .set({ startedAt: now, endedAt: null })
      .where(eq(streamSessions.id, smokeOpenSession.id));
  } else {
    await db.insert(streamSessions).values({
      startedBy: adminId,
      startedAt: now,
      viewerCount: 0,
    });
  }

  const otherOpen = await db
    .select({ id: streamSessions.id })
    .from(streamSessions)
    .where(
      and(
        isNull(streamSessions.endedAt),
        sql`${streamSessions.startedBy} <> ${adminId}`,
      ),
    );
  for (const s of otherOpen) {
    await db
      .update(breakoutSessions)
      .set({ endedAt: now })
      .where(
        and(
          eq(breakoutSessions.streamSessionId, s.id),
          isNull(breakoutSessions.endedAt),
        ),
      );
    await db
      .update(streamSessions)
      .set({ endedAt: now })
      .where(eq(streamSessions.id, s.id));
  }
}

async function ensureSectionsEnabled() {
  // Make sure the Live and Courses tabs are visible in the bottom nav for
  // the test member. Other settings (HMS keys, branding, etc.) are left
  // untouched — they are environment-specific.
  const [existing] = await db.select().from(appSettings).limit(1);
  const desiredSections = {
    feed: true,
    messaging: true,
    lms: true,
    streaming: true,
    referral: true,
    agents: true,
  };
  if (existing) {
    const current = (existing.enabledSections as Record<string, boolean> | null) || {};
    await db
      .update(appSettings)
      .set({ enabledSections: { ...current, ...desiredSections } })
      .where(eq(appSettings.id, existing.id));
  } else {
    await db.insert(appSettings).values({ enabledSections: desiredSections });
  }
}

async function main() {
  assertSafeEnvironment();
  console.log("Ensuring smoke-test fixtures...");

  const adminId = await upsertUser({ ...SMOKE_ADMIN, role: "admin" });
  const memberId = await upsertUser({ ...SMOKE_MEMBER, role: "member" });

  const now = new Date();
  const [existingDm] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, SMOKE_DM_ID))
    .limit(1);

  if (!existingDm) {
    await db.insert(conversations).values({
      id: SMOKE_DM_ID,
      type: "dm",
      name: null,
      createdBy: adminId,
      lastMessageAt: now,
      lastMessagePreview: SMOKE_DM_OPENING,
      messageCount: 1,
      createdAt: now,
    });
    await db.insert(messages).values({
      id: nanoid(),
      conversationId: SMOKE_DM_ID,
      senderId: adminId,
      content: SMOKE_DM_OPENING,
      type: "text",
      createdAt: now,
    });
  }

  await ensureParticipant(SMOKE_DM_ID, adminId, "owner");
  await ensureParticipant(SMOKE_DM_ID, memberId, "member");

  await ensureSectionsEnabled();
  await ensureCourseAndEnrollment(adminId, memberId);
  await ensureActiveStreamSession(adminId);

  console.log("Smoke fixtures ready:");
  console.log(`  admin   #${adminId}  ${SMOKE_ADMIN.email}  (Smoke Admin)`);
  console.log(`  member  #${memberId}  ${SMOKE_MEMBER.email} (Smoke Member)`);
  console.log(`  dm      ${SMOKE_DM_ID}  admin <-> member`);
  console.log(`  course  ${SMOKE_COURSE_ID}  (member enrolled, 1 lesson)`);
  console.log(`  stream  active session by admin (refreshed startedAt)`);
  process.exit(0);
}

main().catch((e) => {
  console.error("Smoke fixture seed failed:", e);
  process.exit(1);
});
