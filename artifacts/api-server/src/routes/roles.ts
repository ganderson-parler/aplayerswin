import { Router, type IRouter } from "express";
import { eq, desc, lt, and, count, ne } from "drizzle-orm";
import { db } from "@workspace/db";
import { memberRoles, userRoleAssignments, roleAuditLog, users } from "@workspace/db/schema";
import { requireAuth, requireRole, invalidateAccountStateCache } from "../shared/auth";
import { ok, error, slugify } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { z } from "zod";

const router: IRouter = Router();

const createRoleSchema = z.object({
  name: z.string().min(1),
  type: z.enum(["capability", "product", "label", "admin"]),
  capabilities: z.array(z.string()).optional(),
  color: z.string().optional(),
  isDefault: z.boolean().optional(),
  autoAssignOnPurchase: z.boolean().optional(),
  purchaseProductIds: z.array(z.string()).optional(),
});

const updateRoleSchema = z.object({
  name: z.string().min(1).optional(),
  capabilities: z.array(z.string()).optional(),
  color: z.string().optional(),
  isDefault: z.boolean().optional(),
  autoAssignOnPurchase: z.boolean().optional(),
  purchaseProductIds: z.array(z.string()).optional(),
});

const assignRoleSchema = z.object({
  userId: z.number(),
  roleId: z.number(),
});

router.get("/roles", requireAuth, async (_req, res) => {
  const roles = await db.select().from(memberRoles).where(eq(memberRoles.isActive, true)).orderBy(desc(memberRoles.createdAt));

  const enriched = await Promise.all(roles.map(async (role) => {
    const [memberCountResult] = await db.select({ count: count() }).from(userRoleAssignments)
      .where(and(eq(userRoleAssignments.roleId, role.id), eq(userRoleAssignments.isActive, true)));
    return {
      ...role,
      createdAt: role.createdAt.toISOString(),
      memberCount: memberCountResult.count,
    };
  }));

  return ok(res, enriched);
});

router.post("/roles", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createRoleSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const slug = slugify(parsed.data.name);

  const [existingActive] = await db.select({ id: memberRoles.id })
    .from(memberRoles)
    .where(and(eq(memberRoles.slug, slug), eq(memberRoles.isActive, true)))
    .limit(1);
  if (existingActive) {
    return error(res, "A role with this name already exists", 409);
  }

  const [existingInactive] = await db.select({ id: memberRoles.id })
    .from(memberRoles)
    .where(and(eq(memberRoles.slug, slug), eq(memberRoles.isActive, false)))
    .limit(1);
  if (existingInactive) {
    await db.update(roleAuditLog).set({ roleId: null }).where(eq(roleAuditLog.roleId, existingInactive.id));
    await db.delete(userRoleAssignments).where(eq(userRoleAssignments.roleId, existingInactive.id));
    await db.delete(memberRoles).where(eq(memberRoles.id, existingInactive.id));
  }

  let role;
  try {
    [role] = await db.insert(memberRoles).values({
      ...parsed.data,
      slug,
    }).returning();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("unique") || msg.includes("duplicate") || (err as { code?: string }).code === "23505") {
      const [conflicting] = await db.select({ id: memberRoles.id, isActive: memberRoles.isActive })
        .from(memberRoles).where(eq(memberRoles.slug, slug)).limit(1);
      if (conflicting && !conflicting.isActive) {
        await db.update(roleAuditLog).set({ roleId: null }).where(eq(roleAuditLog.roleId, conflicting.id));
        await db.delete(userRoleAssignments).where(eq(userRoleAssignments.roleId, conflicting.id));
        await db.delete(memberRoles).where(eq(memberRoles.id, conflicting.id));
        [role] = await db.insert(memberRoles).values({ ...parsed.data, slug }).returning();
      } else {
        return error(res, "A role with this name already exists", 409);
      }
    } else {
      throw err;
    }
  }

  await db.insert(roleAuditLog).values({
    roleId: role.id,
    action: "role_created",
    performedBy: req.user!.userId,
    metadata: { name: role.name, type: role.type },
  });

  return ok(res, { ...role, createdAt: role.createdAt.toISOString(), memberCount: 0 }, 201);
});

router.patch("/roles/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateRoleSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const roleId = parseInt(req.params.id, 10);
  if (isNaN(roleId)) return error(res, "Invalid ID", 400);

  const [role] = await db.update(memberRoles)
    .set(parsed.data)
    .where(eq(memberRoles.id, roleId))
    .returning();

  if (!role) return error(res, "Role not found", 404);

  await db.insert(roleAuditLog).values({
    roleId: role.id,
    action: "role_updated",
    performedBy: req.user!.userId,
    metadata: parsed.data,
  });

  const [memberCountResult] = await db.select({ count: count() }).from(userRoleAssignments)
    .where(and(eq(userRoleAssignments.roleId, role.id), eq(userRoleAssignments.isActive, true)));

  return ok(res, { ...role, createdAt: role.createdAt.toISOString(), memberCount: memberCountResult.count });
});

router.delete("/roles/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const roleId = parseInt(req.params.id, 10);
  if (isNaN(roleId)) return error(res, "Invalid ID", 400);

  const [existingRole] = await db.select({ id: memberRoles.id, name: memberRoles.name, slug: memberRoles.slug })
    .from(memberRoles).where(eq(memberRoles.id, roleId)).limit(1);
  if (!existingRole) return error(res, "Role not found", 404);

  const [activeMemberCount] = await db.select({ count: count() }).from(userRoleAssignments)
    .where(and(eq(userRoleAssignments.roleId, roleId), eq(userRoleAssignments.isActive, true)));

  await db.insert(roleAuditLog).values({
    roleId,
    action: "role_deleted",
    performedBy: req.user!.userId,
    metadata: { name: existingRole.name },
  });

  if (activeMemberCount.count > 0) {
    await db.update(memberRoles).set({
      isActive: false,
      slug: `${existingRole.slug}__deleted_${Date.now()}`,
    }).where(eq(memberRoles.id, roleId));
    await db.update(userRoleAssignments).set({ isActive: false }).where(eq(userRoleAssignments.roleId, roleId));
  } else {
    await db.update(roleAuditLog).set({ roleId: null }).where(eq(roleAuditLog.roleId, roleId));
    await db.delete(userRoleAssignments).where(eq(userRoleAssignments.roleId, roleId));
    await db.delete(memberRoles).where(eq(memberRoles.id, roleId));
  }

  return ok(res, { message: "Role deleted" });
});

router.post("/roles/assign", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = assignRoleSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { userId, roleId } = parsed.data;

  const [activeRow] = await db.select().from(userRoleAssignments)
    .where(and(
      eq(userRoleAssignments.userId, userId),
      eq(userRoleAssignments.roleId, roleId),
      eq(userRoleAssignments.isActive, true)
    )).limit(1);

  if (activeRow) {
    return error(res, "Role already assigned", 409);
  }

  const [inactiveRow] = await db.select().from(userRoleAssignments)
    .where(and(
      eq(userRoleAssignments.userId, userId),
      eq(userRoleAssignments.roleId, roleId),
      eq(userRoleAssignments.isActive, false)
    )).limit(1);

  if (inactiveRow) {
    await db.update(userRoleAssignments)
      .set({ isActive: true, assignedBy: "manual", assignedByUserId: req.user!.userId, createdAt: new Date() })
      .where(eq(userRoleAssignments.id, inactiveRow.id));
  } else {
    await db.insert(userRoleAssignments).values({
      userId,
      roleId,
      assignedBy: "manual",
      assignedByUserId: req.user!.userId,
    });
  }

  await db.insert(roleAuditLog).values({
    roleId,
    userId,
    action: "assigned",
    performedBy: req.user!.userId,
  });

  const [assignedRole] = await db.select({ type: memberRoles.type })
    .from(memberRoles)
    .where(eq(memberRoles.id, roleId))
    .limit(1);

  if (assignedRole?.type === "admin") {
    await db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
    invalidateAccountStateCache(userId);
  }

  return ok(res, { message: "Role assigned" });
});

router.post("/roles/unassign", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = assignRoleSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const { userId, roleId } = parsed.data;

  const deactivated = await db.update(userRoleAssignments)
    .set({ isActive: false })
    .where(and(
      eq(userRoleAssignments.userId, userId),
      eq(userRoleAssignments.roleId, roleId),
      eq(userRoleAssignments.isActive, true),
    ))
    .returning({ id: userRoleAssignments.id });

  await db.insert(roleAuditLog).values({
    roleId,
    userId,
    action: "unassigned",
    performedBy: req.user!.userId,
  });

  const [unassignedRole] = await db.select({ type: memberRoles.type })
    .from(memberRoles)
    .where(eq(memberRoles.id, roleId))
    .limit(1);

  if (deactivated.length > 0 && unassignedRole?.type === "admin") {
    const [targetUser] = await db.select({ role: users.role })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (targetUser?.role === "admin") {
      const remainingAdminBadges = await db.select({ id: userRoleAssignments.id })
        .from(userRoleAssignments)
        .innerJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
        .where(and(
          eq(userRoleAssignments.userId, userId),
          eq(userRoleAssignments.isActive, true),
          eq(memberRoles.type, "admin"),
          ne(userRoleAssignments.roleId, roleId),
        ))
        .limit(1);

      if (remainingAdminBadges.length === 0) {
        await db.update(users).set({ role: "member" }).where(eq(users.id, userId));
        invalidateAccountStateCache(userId);
      }
    }
  }

  return ok(res, { message: "Role removed" });
});

router.get("/roles/user/:userId", requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (isNaN(userId)) return error(res, "Invalid ID", 400);

  const assignments = await db.select({ role: memberRoles })
    .from(userRoleAssignments)
    .leftJoin(memberRoles, eq(userRoleAssignments.roleId, memberRoles.id))
    .where(and(eq(userRoleAssignments.userId, userId), eq(userRoleAssignments.isActive, true)));

  return ok(res, assignments.map((a) => a.role).filter(Boolean).map((role) => ({
    ...role,
    createdAt: role!.createdAt.toISOString(),
  })));
});

router.get("/roles/:id/members", requireAuth, requireRole("admin"), async (req, res) => {
  const roleId = parseInt(req.params.id, 10);
  if (isNaN(roleId)) return error(res, "Invalid ID", 400);

  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions = [
    eq(userRoleAssignments.roleId, roleId),
    eq(userRoleAssignments.isActive, true),
  ];
  if (cursor) conditions.push(lt(userRoleAssignments.createdAt, new Date(cursor)));

  const rows = await db
    .select({ assignment: userRoleAssignments, user: users })
    .from(userRoleAssignments)
    .leftJoin(users, eq(userRoleAssignments.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(userRoleAssignments.createdAt))
    .limit(limit + 1);

  const enriched = rows.map((r) => ({
    id: r.user!.id,
    email: r.user!.email,
    username: r.user!.username,
    role: r.user!.role,
    firstName: r.user!.firstName,
    lastName: r.user!.lastName,
    isActive: r.user!.isActive,
    twoFactorEnabled: r.user!.twoFactorEnabled,
    createdAt: r.assignment.createdAt.toISOString(),
  }));

  const result = buildPaginatedResponse(enriched, limit, (item) => item.createdAt);
  return res.json(result);
});

router.get("/roles/audit", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions: ReturnType<typeof eq>[] = [];
  if (cursor) conditions.push(lt(roleAuditLog.createdAt, new Date(cursor)));

  const rows = await db
    .select({
      log: roleAuditLog,
      roleName: memberRoles.name,
      userName: users.username,
    })
    .from(roleAuditLog)
    .leftJoin(memberRoles, eq(roleAuditLog.roleId, memberRoles.id))
    .leftJoin(users, eq(roleAuditLog.userId, users.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(roleAuditLog.createdAt))
    .limit(limit + 1);

  const enriched = rows.map((r) => ({
    id: r.log.id,
    roleId: r.log.roleId,
    userId: r.log.userId,
    action: r.log.action,
    performedBy: r.log.performedBy,
    metadata: r.log.metadata,
    createdAt: r.log.createdAt.toISOString(),
    roleName: r.roleName || null,
    userName: r.userName || null,
    performedByName: null,
  }));

  const result = buildPaginatedResponse(enriched, limit, (item) => item.createdAt);
  return res.json(result);
});

export default router;
