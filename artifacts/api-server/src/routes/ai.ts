import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../shared/auth";
import { ok, error } from "../shared/utils";
import { getAIStatus, generateContentSuggestion, moderateContent } from "../services/ai";

const router: IRouter = Router();

// GET /ai/status — check if AI features are available
router.get("/ai/status", (_req, res) => {
  return ok(res, getAIStatus());
});

const suggestSchema = z.object({
  prompt: z.string().min(1).max(2000),
  context: z.string().max(2000).optional(),
});

// POST /ai/suggest — generate content suggestion
router.post("/ai/suggest", requireAuth, async (req, res) => {
  const status = getAIStatus();
  if (!status.available) return error(res, "AI features are not configured", 503);

  const parsed = suggestSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  try {
    const result = await generateContentSuggestion(parsed.data.prompt, parsed.data.context);
    return ok(res, result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "AI generation failed";
    return error(res, message, 500);
  }
});

const moderateSchema = z.object({
  content: z.string().min(1).max(10000),
});

// POST /ai/moderate — moderate content (admin only)
router.post("/ai/moderate", requireAuth, requireRole("admin"), async (req, res) => {
  const status = getAIStatus();
  if (!status.available) return error(res, "AI features are not configured", 503);

  const parsed = moderateSchema.safeParse(req.body);
  if (!parsed.success) return error(res, "Validation failed", 400);

  try {
    const result = await moderateContent(parsed.data.content);
    return ok(res, result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "AI moderation failed";
    return error(res, message, 500);
  }
});

export default router;
