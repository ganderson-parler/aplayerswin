import { db } from "./index";
import { users, userProfiles, topics, cards, cardComments, appSettings, memberRoles, userRoleAssignments } from "./schema";
import bcrypt from "bcrypt";
import { nanoid } from "nanoid";
import { eq } from "drizzle-orm";

async function seed() {
  console.log("Seeding database...");

  const [existingAdmin] = await db.select().from(users).where(eq(users.email, "admin@lionsnotsheep.com")).limit(1);
  if (existingAdmin) {
    console.log("Database already seeded. Skipping.");
    process.exit(0);
  }

  const adminHash = await bcrypt.hash("admin123!", 10);
  const memberHash = await bcrypt.hash("member123!", 10);

  const [admin] = await db.insert(users).values({
    email: "admin@lionsnotsheep.com",
    username: "admin",
    passwordHash: adminHash,
    role: "admin",
    firstName: "Alex",
    lastName: "Rivera",
  }).returning();

  const memberNames = [
    { email: "sarah@example.com", username: "sarahj", firstName: "Sarah", lastName: "Johnson" },
    { email: "marcus@example.com", username: "marcusl", firstName: "Marcus", lastName: "Lee" },
    { email: "emma@example.com", username: "emmaw", firstName: "Emma", lastName: "Williams" },
    { email: "david@example.com", username: "davidc", firstName: "David", lastName: "Chen" },
    { email: "olivia@example.com", username: "oliviam", firstName: "Olivia", lastName: "Martinez" },
  ];

  const members = [];
  for (const m of memberNames) {
    const [user] = await db.insert(users).values({
      ...m,
      passwordHash: memberHash,
      role: "member",
    }).returning();
    members.push(user);
    await db.insert(userProfiles).values({
      userId: user.id,
      bio: `Community member and ${["designer", "developer", "creator", "strategist", "builder"][members.length - 1]}`,
      location: ["San Francisco", "New York", "London", "Tokyo", "Berlin"][members.length - 1],
    });
  }

  await db.insert(userProfiles).values({
    userId: admin.id,
    bio: "Community admin and founder",
    location: "San Francisco",
  });

  const topicData = [
    { id: nanoid(), name: "General Discussion", slug: "general-discussion", type: "general", description: "Open conversations about anything community-related" },
    { id: nanoid(), name: "Announcements", slug: "announcements", type: "channel", description: "Official updates and news from the team" },
    { id: nanoid(), name: "Getting Started", slug: "getting-started", type: "course", description: "Resources for new members" },
    { id: nanoid(), name: "Design Corner", slug: "design-corner", type: "group", description: "Share and discuss design work" },
    { id: nanoid(), name: "Dev Talk", slug: "dev-talk", type: "general", description: "Technical discussions and coding tips" },
  ];

  const createdTopics = [];
  for (const t of topicData) {
    const [topic] = await db.insert(topics).values({ ...t, createdBy: admin.id }).returning();
    createdTopics.push(topic);
  }

  const cardData = [
    { topicIdx: 1, authorIdx: -1, type: "post", title: "Welcome to Lions Not Sheep Brotherhood", content: "We are thrilled to launch our community platform. This is a space for connection, learning, and growth. Introduce yourself in the General Discussion topic and let us know what brings you here.", status: "published", visibility: "public" },
    { topicIdx: 0, authorIdx: 0, type: "post", title: "What tools are you using in 2025?", content: "I have been exploring new productivity tools lately and would love to hear what everyone else is using. Drop your favorites below!", status: "published", visibility: "members" },
    { topicIdx: 0, authorIdx: 1, type: "post", title: "Book recommendations for community builders", content: "Just finished reading 'The Art of Gathering' by Priya Parker. Highly recommend it for anyone building communities. What are you reading?", status: "published", visibility: "members" },
    { topicIdx: 3, authorIdx: 2, type: "post", title: "My latest UI exploration", content: "Sharing some experimental layouts I have been working on. Trying to push the boundaries of what feels natural in web design. Would love feedback from the group.", status: "published", visibility: "members" },
    { topicIdx: 4, authorIdx: 3, type: "post", title: "TypeScript tips that changed my workflow", content: "After years of TypeScript, here are the patterns I keep coming back to: 1) Discriminated unions for state machines 2) Template literal types for API routes 3) Branded types for IDs", status: "published", visibility: "members" },
    { topicIdx: 2, authorIdx: -1, type: "post", title: "Getting Started Guide", content: "Welcome aboard! Here is everything you need to know to get the most out of this community. Start by completing your profile, then explore the topics that interest you.", status: "published", visibility: "public" },
    { topicIdx: 0, authorIdx: 4, type: "event", title: "Community Call - Friday at 3pm", content: "Join us for our weekly community call where we will discuss upcoming features and hear from members.", status: "published", visibility: "members", metadata: { eventDate: "2026-04-04T15:00:00Z", eventDuration: 60 } },
    { topicIdx: 4, authorIdx: 1, type: "post", title: "Best practices for API design", content: "Been thinking a lot about API design patterns. REST vs GraphQL vs tRPC — each has its place. What is your go-to approach?", status: "published", visibility: "members" },
    { topicIdx: 0, authorIdx: 2, type: "poll", title: "What topic should we cover next?", content: "Help us decide the focus for our next deep-dive session", status: "published", visibility: "members", metadata: { options: ["AI/ML Applications", "Design Systems", "Community Building", "Product Strategy"] } },
    { topicIdx: 3, authorIdx: 0, type: "post", title: "Color theory in practice", content: "Applied some color theory principles to a recent project and the results were dramatic. Sharing my process and the before/after.", status: "draft", visibility: "members" },
  ];

  for (const c of cardData) {
    const authorId = c.authorIdx === -1 ? admin.id : members[c.authorIdx].id;
    const [card] = await db.insert(cards).values({
      id: nanoid(),
      topicId: createdTopics[c.topicIdx].id,
      authorId,
      type: c.type,
      title: c.title,
      content: c.content,
      status: c.status,
      visibility: c.visibility as "public" | "members" | "paid" | "private",
      metadata: (c as Record<string, unknown>).metadata || null,
      likeCount: Math.floor(Math.random() * 20),
      commentCount: 0,
    }).returning();

    if (c.status === "published" && Math.random() > 0.3) {
      const commenter = members[Math.floor(Math.random() * members.length)];
      const comments = [
        "Great post! Really resonates with my experience.",
        "This is exactly what I needed. Thanks for sharing!",
        "Interesting perspective. I would add that...",
        "Love this! Can you share more details?",
        "Bookmarking this for later. Such valuable insights.",
      ];
      await db.insert(cardComments).values({
        cardId: card.id,
        authorId: commenter.id,
        content: comments[Math.floor(Math.random() * comments.length)],
      });
      await db.update(cards).set({ commentCount: 1 }).where(eq(cards.id, card.id));
    }
  }

  const roleData = [
    { name: "Moderator", slug: "moderator", type: "capability", capabilities: ["moderate_content", "manage_comments"], color: "#2563eb" },
    { name: "Pro Member", slug: "pro-member", type: "product", capabilities: ["access_premium"], color: "#d97706" },
    { name: "Founding Member", slug: "founding-member", type: "label", capabilities: [], color: "#059669" },
  ];

  for (const r of roleData) {
    const [role] = await db.insert(memberRoles).values(r).returning();

    if (r.slug === "founding-member") {
      for (const member of members.slice(0, 3)) {
        await db.insert(userRoleAssignments).values({
          userId: member.id,
          roleId: role.id,
          assignedBy: "manual",
          assignedByUserId: admin.id,
        });
      }
    }
  }

  await db.insert(appSettings).values({
    appName: "Lions Not Sheep Brotherhood",
    primaryColor: "#d97706",
    gradientStart: "#f59e0b",
    gradientEnd: "#d97706",
  });

  console.log("Seeding complete!");
  console.log(`Admin: admin@lionsnotsheep.com / admin123!`);
  console.log(`Members: sarah@example.com / member123! (and 4 others)`);
  process.exit(0);
}

seed().catch((e) => {
  console.error("Seed failed:", e);
  process.exit(1);
});
