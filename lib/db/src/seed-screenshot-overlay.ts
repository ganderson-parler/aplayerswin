// Screenshot-only data polish overlay (task #253).
//
// IMPORTANT — READ BEFORE RUNNING:
//
// This script is a SECOND-STAGE seed that runs ON TOP OF the smoke fixture
// seed. It rewrites the human-readable copy of the smoke-test data —
// names, course title, lesson body, DM message — with App-Store-safe
// content so that the App Store screenshot generator
// (`pnpm --filter @workspace/communitas run screenshots:appstore`) can
// shoot pages with no "Smoke Course / Smoke Admin / task-102" leakage in
// view of Apple's reviewers.
//
// Why this is a separate file (not folded into seed-smoke-fixtures.ts):
//
//   The Maestro pre-TestFlight smoke flow at
//   `artifacts/communitas/maestro/smoke.yaml` looks for the literal
//   strings "Smoke Admin", "Smoke Course", and "Smoke Lesson" via
//   `tapOn:` and `assertVisible:` selectors. If we renamed those rows
//   in the canonical smoke fixture, every Maestro run on `ios-build`
//   would break. By keeping this overlay separate we get the best of
//   both worlds:
//
//     1. `seed:smoke`        → deterministic data with the legacy strings
//                               that Maestro's selectors depend on.
//     2. `seed:screenshots`  → re-runs `seed:smoke` first, then patches
//                               the same rows with polished copy. Only
//                               run by the screenshot generator.
//
//   Maestro must always re-run `seed:smoke` itself before its flow (it
//   already does — see `cap:smoke:ios`), so this overlay is naturally
//   ephemeral: the next Maestro run restores the canonical strings.
//
// Safety guards (identical to seed-smoke-fixtures.ts):
//   - NODE_ENV must NOT be "production".
//   - ALLOW_SMOKE_SEED must be set to "1".
//
// Run with:
//   ALLOW_SMOKE_SEED=1 NODE_ENV=development \
//     pnpm --filter @workspace/db run seed:screenshots

import { db } from "./index";
import { users, userProfiles } from "./schema/users";
import { topics, cards } from "./schema/feed";
import { conversations, messages } from "./schema/messaging";
import { subscriptionPlans, userSubscriptions } from "./schema/billing";
import { streamSessions } from "./schema/streaming";
import { eq, sql } from "drizzle-orm";

const SMOKE_ADMIN_EMAIL = "smoke-admin@lionsnotsheep.test";
const SMOKE_MEMBER_EMAIL = "smoke-member@lionsnotsheep.test";
const SMOKE_COURSE_ID = "smoke_course";
const SMOKE_LESSON_ID = "smoke_lesson_1";
const SMOKE_DM_ID = "smoke_dm_admin_member";

// Polished copy. None of these strings reference "smoke", "test",
// "task-...", or anything that would look like internal-only data to a
// reviewer scrolling the App Store listing.
const POLISHED = {
  admin: { firstName: "James", lastName: "Carter", username: "james_carter" },
  member: {
    firstName: "Marcus",
    lastName: "Reed",
    username: "marcus_reed",
    bio:
      "Husband, father, and lifelong learner. Joining the Brotherhood to " +
      "sharpen iron with iron and lead by example, every day.",
  },
  course: {
    name: "Foundations of Leadership",
    description:
      "Master the principles of mature, accountable leadership — at home, " +
      "at work, and in your community.",
  },
  lesson: {
    title: "Module 1 — Owning the Outcome",
    // Plain text only, no inline HTML or <video> tags. The lesson detail
    // page renders this through a sanitizer that lets paragraphs through;
    // the feed surface escapes the same content as text. Either way the
    // rendered output stays clean.
    content:
      "Leadership starts with ownership. The men we admire most aren't the " +
      "loudest in the room — they're the ones who take the hit, do the " +
      "work, and bring others up with them. In this module you'll learn " +
      "how to claim the outcome of every decision you make, even the ones " +
      "that go sideways. That single shift is what separates a man who " +
      "talks about being a leader from a man who is one.",
  },
  // The DM thread is rebuilt as a short multi-message conversation so the
  // chat-view screenshot looks lived-in rather than a one-line stub. Order
  // matters: index 0 is rendered first (oldest at top, newest at bottom)
  // and the lastMessagePreview on the conversation row is set from the
  // last entry. `from` is "admin" or "member" and gets resolved to the
  // matching user id at insert time.
  dm: [
    {
      from: "admin",
      content:
        "Welcome to the Brotherhood, brother. Glad to have you in the room.",
    },
    {
      from: "admin",
      content:
        "Quick orientation: the home feed is where the daily conversation " +
        "happens. Courses are under the Courses tab — start with " +
        "Foundations of Leadership.",
    },
    {
      from: "member",
      content:
        "Appreciate it, James. Just finished Module 1 — that hit hard. " +
        "Going to tighten a few things up at home this week.",
    },
    {
      from: "admin",
      content:
        "That's the work. Drop a note in the feed when you have a win " +
        "from it — the rest of the brothers feed off that.",
    },
    {
      from: "member",
      content: "Will do. Thanks for the welcome.",
    },
  ],
  // A "completed" past stream so the /app/past-streams page renders an
  // actual recording row instead of the empty state. We don't actually
  // play the URL — App Store Connect screenshots are static — but the
  // `recording_url` column must be NOT NULL for the recording to be
  // listed by GET /api/streaming/recordings.
  pastStream: {
    title: "Sunday Sit-Down: Leading at Home",
    summary:
      "Open conversation on what mature leadership looks like inside the " +
      "four walls of your own home — being a steady presence, owning the " +
      "tone, and showing up consistently for your wife and kids.",
    keyTopics: ["Presence over performance", "Holding the line", "Repair after conflict"],
    actionItems: [
      "Pick one routine this week and own it end-to-end with no reminders.",
      "Have one 10-minute, no-phones conversation with each of your kids.",
    ],
  },
} as const;

function assertSafeEnvironment() {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "Refusing to run screenshot overlay: NODE_ENV=production. " +
        "This overlay must never touch a production database.",
    );
    process.exit(2);
  }
  if (process.env.ALLOW_SMOKE_SEED !== "1") {
    console.error(
      "Refusing to run screenshot overlay: ALLOW_SMOKE_SEED is not '1'. " +
        "Set ALLOW_SMOKE_SEED=1 in your local/CI environment to proceed.",
    );
    process.exit(2);
  }
}

async function getUserId(email: string): Promise<number> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (!row) {
    throw new Error(
      `User ${email} not found. Run \`pnpm --filter @workspace/db run seed:smoke\` first.`,
    );
  }
  return row.id;
}

async function ensureProfile(userId: number, bio: string) {
  // user_profiles is 1:1 with users but the row may not exist yet for a
  // fresh smoke seed. Upsert by user_id.
  // Always stamp onboardingCompletedAt so the app's onboarding gate
  // does not redirect the smoke member to /onboarding during screenshots.
  const now = new Date();
  const [existing] = await db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);
  if (existing) {
    await db.update(userProfiles)
      .set({ bio, onboardingCompletedAt: now })
      .where(eq(userProfiles.id, existing.id));
  } else {
    await db.insert(userProfiles).values({ userId, bio, onboardingCompletedAt: now });
  }
}

async function polishUsers() {
  const adminId = await getUserId(SMOKE_ADMIN_EMAIL);
  const memberId = await getUserId(SMOKE_MEMBER_EMAIL);
  await db.update(users).set(POLISHED.admin).where(eq(users.id, adminId));
  await db.update(users).set({
    firstName: POLISHED.member.firstName,
    lastName: POLISHED.member.lastName,
    username: POLISHED.member.username,
  }).where(eq(users.id, memberId));
  await ensureProfile(memberId, POLISHED.member.bio);
  return { adminId, memberId };
}

async function polishCourse() {
  await db
    .update(topics)
    .set({ name: POLISHED.course.name, description: POLISHED.course.description })
    .where(eq(topics.id, SMOKE_COURSE_ID));
  await db
    .update(cards)
    .set({ title: POLISHED.lesson.title, content: POLISHED.lesson.content })
    .where(eq(cards.id, SMOKE_LESSON_ID));

  // The legacy demo seed (lib/db/src/seed.ts, run before smoke fixtures
  // ever existed) ships a course called "Leadership 101" whose
  // description is the literal string "Test course". That row surfaces
  // on the /app/courses page above the smoke course in alphabetical
  // order, so it lands in 03-courses.png. Clean its description to
  // App-Store-safe copy. We match by the legacy "Test course"
  // description rather than a hard-coded id (the id is a nanoid that
  // varies between fresh seeds) so this stays robust across reseeds.
  await db
    .update(topics)
    .set({
      description:
        "Build a foundation in modern leadership: communication, " +
        "responsibility, and the habits that turn intention into impact.",
    })
    .where(sql`${topics.description} = 'Test course'`);

  // Sweep any leftover live_stream "test" cards out of any feed that
  // might surface them (e.g. the home feed shows live_stream cards
  // ordered by created_at, and the recordings list surfaces a card once
  // its stream finishes). Status='deleted' hides them from queries that
  // filter by status. We do NOT touch the row id or referenced foreign
  // keys — this is purely a visibility tweak that the next seed:smoke
  // does not undo (these rows live outside the smoke fixture set, so
  // they stay archived until manually re-published).
  await db
    .update(cards)
    .set({ status: "deleted" })
    .where(sql`
      ${cards.type} = 'live_stream'
      AND ${cards.status} = 'published'
      AND ${cards.title} ILIKE '%test%'
    `);
}

async function polishDm(adminId: number, memberId: number) {
  // Build a 5-message conversation in place. The seed:smoke fixture only
  // creates a single welcome message in this DM, which makes the chat
  // screenshot look anemic on a 6.9" portrait viewport. We delete the
  // single seeded row and re-insert a short scripted thread so the
  // capture shows a real-looking exchange.
  await db.delete(messages).where(eq(messages.conversationId, SMOKE_DM_ID));

  // Space the messages out by one minute each, with the most recent
  // ~10 minutes ago. This puts a clean "Sunday" / "today" date separator
  // in the chat view rather than a row of identical timestamps.
  const now = Date.now();
  const rows = POLISHED.dm.map((m, idx) => {
    const minutesAgo = (POLISHED.dm.length - idx) * 1 + 9;
    return {
      id: `${SMOKE_DM_ID}_msg_${idx + 1}`,
      conversationId: SMOKE_DM_ID,
      senderId: m.from === "admin" ? adminId : memberId,
      content: m.content,
      type: "text",
      createdAt: new Date(now - minutesAgo * 60_000),
    };
  });
  await db.insert(messages).values(rows);

  const last = POLISHED.dm[POLISHED.dm.length - 1];
  await db
    .update(conversations)
    .set({
      lastMessagePreview: last.content.slice(0, 200),
      messageCount: POLISHED.dm.length,
    })
    .where(eq(conversations.id, SMOKE_DM_ID));
}

async function polishPastStreams(adminId: number) {
  // The seed-smoke fixture creates one ACTIVE stream session for the
  // home-feed live banner. Insert a SECOND, completed session that has
  // an ended_at + recording_url, so /app/past-streams renders a real
  // recording row rather than the "No recordings yet" empty state.
  // We don't link this to a card (cardId is nullable on stream_sessions
  // and the past-streams query left-joins it), so it surfaces as a
  // standalone past stream titled by its summary.
  // Idempotent: clear any prior screenshot-overlay-inserted past stream
  // (matched by recording_url marker) before inserting a fresh one.
  const screenshotMarker = "https://example.invalid/past-streams/screenshot-fixture";
  await db
    .delete(streamSessions)
    .where(eq(streamSessions.recordingUrl, screenshotMarker));
  const startedAt = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000); // 4d ago
  const endedAt = new Date(startedAt.getTime() + 62 * 60 * 1000); // 62 min long
  await db.insert(streamSessions).values({
    cardId: null,
    startedBy: adminId,
    viewerCount: 0,
    peakViewers: 47,
    recordingUrl: screenshotMarker,
    startedAt,
    endedAt,
    endedBy: "host",
    summaryText: POLISHED.pastStream.summary,
    keyTopics: [...POLISHED.pastStream.keyTopics],
    actionItems: [...POLISHED.pastStream.actionItems],
  });
  // The list view falls back to "Untitled stream" when cardId is null.
  // Create a tiny lightweight cards row to act as a title carrier and
  // re-link it. Card ids must be unique text — use a deterministic id.
  const titleCardId = "smoke_past_stream_title";
  // Reuse the smoke course topic as a parent — the card is status=deleted
  // so it's invisible to feed listings; we only need it to satisfy the
  // not-null topic_id FK so the past-streams join can pull `cards.title`.
  await db
    .insert(cards)
    .values({
      id: titleCardId,
      topicId: SMOKE_COURSE_ID,
      authorId: adminId,
      type: "live_stream",
      title: POLISHED.pastStream.title,
      content: POLISHED.pastStream.summary,
      status: "deleted",
    })
    .onConflictDoUpdate({
      target: cards.id,
      set: {
        title: POLISHED.pastStream.title,
        content: POLISHED.pastStream.summary,
        status: "deleted",
      },
    });
  await db
    .update(streamSessions)
    .set({ cardId: titleCardId })
    .where(eq(streamSessions.recordingUrl, screenshotMarker));
}

async function polishMemberSubscription(memberId: number) {
  const now = new Date();
  const periodEnd = new Date(now);
  periodEnd.setDate(periodEnd.getDate() + 30);
  await db
    .insert(userSubscriptions)
    .values({
      userId: memberId,
      planId: 1,
      source: "admin",
      status: "active",
      billingInterval: "monthly",
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
    })
    .onConflictDoUpdate({
      target: userSubscriptions.userId,
      set: {
        status: "active",
        planId: 1,
        source: "admin",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
    });
}

async function polishPaywallPlans() {
  // The paywall renders every active plan ordered by sort_order. The
  // legacy seed contains "Test Plan" / "Test IAP Plan" rows (ids 5 and
  // 6) at sort_order 0, which beat the real "Brotherhood Pro" (sort 1)
  // and "Brotherhood Elite" (sort 2) rows to the top of the list.
  // For screenshots we want the real plan tiers visible. We do NOT
  // delete the test rows (other tests / Stripe webhook fixtures may
  // depend on them) — we just deactivate them for this run. The next
  // `seed:smoke` (or any other plan-touching seed) restores them.
  await db
    .update(subscriptionPlans)
    .set({ isActive: false })
    .where(sql`${subscriptionPlans.name} IN ('Test Plan', 'Test IAP Plan')`);
}

async function main() {
  assertSafeEnvironment();
  console.log("Applying screenshot polish overlay...");
  const { adminId, memberId } = await polishUsers();
  await polishCourse();
  await polishDm(adminId, memberId);
  await polishPastStreams(adminId);
  await polishPaywallPlans();
  await polishMemberSubscription(memberId);
  console.log("Polished:");
  console.log(`  user #${adminId}  -> ${POLISHED.admin.firstName} ${POLISHED.admin.lastName}`);
  console.log(`  user #${memberId}  -> ${POLISHED.member.firstName} ${POLISHED.member.lastName} (+ bio)`);
  console.log(`  course ${SMOKE_COURSE_ID}  -> "${POLISHED.course.name}"`);
  console.log(`  lesson ${SMOKE_LESSON_ID}  -> "${POLISHED.lesson.title}"`);
  console.log(`  dm     ${SMOKE_DM_ID}  -> ${POLISHED.dm.length}-message thread`);
  console.log(`  past   1 finished stream session inserted for /app/past-streams`);
  console.log(`  plans  Test Plan / Test IAP Plan deactivated for this run`);
  console.log(`  sub    smoke member #${memberId} -> active subscription (plan 1, admin source)`);
  process.exit(0);
}

main().catch((e) => {
  console.error("Screenshot overlay seed failed:", e);
  process.exit(1);
});
