import { Router, type IRouter } from "express";
import { eq, desc, and, lt } from "drizzle-orm";
import { db } from "@workspace/db";
import { aiAgentTemplates, aiAgents, aiAgentActivityLog } from "@workspace/db/schema";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error, generateId } from "../shared/utils";
import { parsePaginationParams, buildPaginatedResponse } from "../shared/pagination";
import { isAIConfigured } from "@workspace/integrations-anthropic-ai";
import { processAgent, processAllAgents } from "../services/agent-feed";
import { z } from "zod";

const router: IRouter = Router();

const VALID_CAPABILITIES = [
  "content_summary",
  "moderation",
  "welcome",
  "faq",
] as const;

// --- Agent Templates ---

const createTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  capabilities: z.array(z.enum(VALID_CAPABILITIES)).min(1),
  defaultSystemPrompt: z.string().max(4000).optional(),
});

const updateTemplateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  capabilities: z.array(z.enum(VALID_CAPABILITIES)).min(1).optional(),
  defaultSystemPrompt: z.string().max(4000).optional(),
  isActive: z.boolean().optional(),
});

// GET /agents/templates — list all templates
router.get("/agents/templates", requireAuth, requireRole("admin"), async (_req, res) => {
  const templates = await db
    .select()
    .from(aiAgentTemplates)
    .orderBy(desc(aiAgentTemplates.createdAt));

  return ok(res, templates.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })));
});

// GET /agents/templates/:id — get single template
router.get("/agents/templates/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const [template] = await db
    .select()
    .from(aiAgentTemplates)
    .where(eq(aiAgentTemplates.id, req.params.id))
    .limit(1);

  if (!template) return error(res, "Template not found", 404);
  return ok(res, { ...template, createdAt: template.createdAt.toISOString() });
});

// POST /agents/templates — create template
router.post("/agents/templates", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createTemplateSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const id = generateId();
  const [template] = await db.insert(aiAgentTemplates).values({
    id,
    ...parsed.data,
    capabilities: parsed.data.capabilities as string[],
  }).returning();

  return ok(res, { ...template, createdAt: template.createdAt.toISOString() }, 201);
});

// PATCH /agents/templates/:id — update template
router.patch("/agents/templates/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateTemplateSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db
    .select()
    .from(aiAgentTemplates)
    .where(eq(aiAgentTemplates.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Template not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;
  if (parsed.data.capabilities !== undefined) updates.capabilities = parsed.data.capabilities;
  if (parsed.data.defaultSystemPrompt !== undefined) updates.defaultSystemPrompt = parsed.data.defaultSystemPrompt;
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;

  const [updated] = await db
    .update(aiAgentTemplates)
    .set(updates)
    .where(eq(aiAgentTemplates.id, req.params.id))
    .returning();

  return ok(res, { ...updated, createdAt: updated.createdAt.toISOString() });
});

// DELETE /agents/templates/:id — soft-delete (deactivate) template
router.delete("/agents/templates/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db
    .select()
    .from(aiAgentTemplates)
    .where(eq(aiAgentTemplates.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Template not found", 404);
  if (existing.isSystem) return error(res, "Cannot delete system templates", 400);

  await db
    .update(aiAgentTemplates)
    .set({ isActive: false })
    .where(eq(aiAgentTemplates.id, req.params.id));

  return ok(res, { message: "Template deactivated" });
});

// --- Agent Instances ---

const VALID_STATUSES = ["active", "paused", "error", "disabled"] as const;

const createAgentSchema = z.object({
  templateId: z.string().min(1),
  name: z.string().min(1).max(100),
  systemPrompt: z.string().max(4000).optional(),
  config: z.record(z.unknown()).optional(),
  watchedTopicIds: z.array(z.string()).optional(),
  maxCardsPerDay: z.number().int().min(1).max(100).optional(),
});

const updateAgentSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  systemPrompt: z.string().max(4000).optional(),
  config: z.record(z.unknown()).optional(),
  watchedTopicIds: z.array(z.string()).optional(),
  status: z.enum(VALID_STATUSES).optional(),
  maxCardsPerDay: z.number().int().min(1).max(100).optional(),
});

// GET /agents — list active agent instances
router.get("/agents", requireAuth, requireRole("admin"), async (_req, res) => {
  const agents = await db
    .select()
    .from(aiAgents)
    .orderBy(desc(aiAgents.createdAt));

  return ok(res, agents.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })));
});

// GET /agents/:id — get single agent
router.get("/agents/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const [agent] = await db
    .select()
    .from(aiAgents)
    .where(eq(aiAgents.id, req.params.id))
    .limit(1);

  if (!agent) return error(res, "Agent not found", 404);
  return ok(res, { ...agent, createdAt: agent.createdAt.toISOString() });
});

// POST /agents — create agent from template
router.post("/agents", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = createAgentSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  // Verify template exists
  const [template] = await db
    .select()
    .from(aiAgentTemplates)
    .where(and(eq(aiAgentTemplates.id, parsed.data.templateId), eq(aiAgentTemplates.isActive, true)))
    .limit(1);

  if (!template) return error(res, "Template not found or inactive", 404);

  const id = generateId();
  const [agent] = await db.insert(aiAgents).values({
    id,
    templateId: parsed.data.templateId,
    name: parsed.data.name,
    systemPrompt: parsed.data.systemPrompt,
    config: parsed.data.config || {},
    watchedTopicIds: parsed.data.watchedTopicIds as string[] | undefined,
    maxCardsPerDay: parsed.data.maxCardsPerDay || 10,
  }).returning();

  return ok(res, { ...agent, createdAt: agent.createdAt.toISOString() }, 201);
});

// PATCH /agents/:id — update agent config
router.patch("/agents/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = updateAgentSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  const [existing] = await db
    .select()
    .from(aiAgents)
    .where(eq(aiAgents.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Agent not found", 404);

  const updates: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.systemPrompt !== undefined) updates.systemPrompt = parsed.data.systemPrompt;
  if (parsed.data.config !== undefined) updates.config = parsed.data.config;
  if (parsed.data.watchedTopicIds !== undefined) updates.watchedTopicIds = parsed.data.watchedTopicIds;
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;
  if (parsed.data.maxCardsPerDay !== undefined) updates.maxCardsPerDay = parsed.data.maxCardsPerDay;

  const [updated] = await db
    .update(aiAgents)
    .set(updates)
    .where(eq(aiAgents.id, req.params.id))
    .returning();

  return ok(res, { ...updated, createdAt: updated.createdAt.toISOString() });
});

// DELETE /agents/:id — disable agent
router.delete("/agents/:id", requireAuth, requireRole("admin"), async (req, res) => {
  const [existing] = await db
    .select()
    .from(aiAgents)
    .where(eq(aiAgents.id, req.params.id))
    .limit(1);

  if (!existing) return error(res, "Agent not found", 404);

  await db
    .update(aiAgents)
    .set({ status: "disabled" })
    .where(eq(aiAgents.id, req.params.id));

  return ok(res, { message: "Agent disabled" });
});

// GET /agents/:id/activity — paginated activity log
router.get("/agents/:id/activity", requireAuth, requireRole("admin"), async (req, res) => {
  const { limit, cursor } = parsePaginationParams(req.query as Record<string, unknown>);

  const conditions: ReturnType<typeof eq>[] = [
    eq(aiAgentActivityLog.agentId, req.params.id),
  ];
  if (cursor) conditions.push(lt(aiAgentActivityLog.createdAt, new Date(cursor)));

  const rows = await db
    .select()
    .from(aiAgentActivityLog)
    .where(and(...conditions))
    .orderBy(desc(aiAgentActivityLog.createdAt))
    .limit(limit + 1);

  const result = buildPaginatedResponse(
    rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    limit,
    (item) => item.createdAt
  );
  return res.json(result);
});

// POST /agents/process — trigger agent task processing
router.post("/agents/process", requireAuth, requireRole("admin"), async (req, res) => {
  if (!isAIConfigured()) return error(res, "AI features are not configured", 503);

  const { agentId } = req.body || {};

  try {
    const results = agentId
      ? await processAgent(agentId)
      : await processAllAgents();

    return ok(res, { results });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Processing failed";
    return error(res, message, 500);
  }
});

export default router;
