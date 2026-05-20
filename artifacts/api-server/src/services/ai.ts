import { getAnthropicClient, isAIConfigured } from "@workspace/integrations-anthropic-ai";

const MODEL = "claude-sonnet-4-5";

export function getAIStatus() {
  return { available: isAIConfigured(), model: MODEL };
}

export async function generateContentSuggestion(
  prompt: string,
  context?: string
): Promise<{ suggestion: string; tokensUsed: number }> {
  const client = getAnthropicClient();
  if (!client) throw new Error("AI not configured");

  const systemPrompt = `You are a content assistant for the Lions Not Sheep Brotherhood community.
Help members create engaging posts. Be motivational, authentic, and direct.
${context ? `Context: ${context}` : ""}
Provide a well-structured post suggestion. Keep it concise but impactful.`;

  const start = Date.now();
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 8192,
    system: systemPrompt,
    messages: [{ role: "user", content: prompt }],
  });

  const block = message.content[0];
  const suggestion = block.type === "text" ? block.text : "";
  const tokensUsed = (message.usage?.input_tokens || 0) + (message.usage?.output_tokens || 0);

  return { suggestion, tokensUsed };
}

export interface ModerationResult {
  approved: boolean;
  reason: string;
  categories: string[];
  confidence: number;
  tokensUsed: number;
}

export async function moderateContent(content: string): Promise<ModerationResult> {
  const client = getAnthropicClient();
  if (!client) throw new Error("AI not configured");

  const systemPrompt = `You are a content moderator for the Lions Not Sheep Brotherhood community.
Evaluate the following content against community guidelines:
- No hate speech, harassment, or threats
- No spam or excessive self-promotion
- No explicit adult content
- Content should be constructive and aligned with personal growth

You MUST respond with ONLY a valid JSON object, no markdown, no code fences, no explanation:
{"approved":true,"reason":"brief explanation","categories":[],"confidence":0.95}

If content violates guidelines, set approved to false and list the categories.`;

  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 8192,
    system: systemPrompt,
    messages: [{ role: "user", content }],
  });

  const block = message.content[0];
  const text = block.type === "text" ? block.text : "{}";
  const tokensUsed = (message.usage?.input_tokens || 0) + (message.usage?.output_tokens || 0);

  try {
    // Strip markdown code fences if present
    const cleaned = text.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
    const parsed = JSON.parse(cleaned);
    return {
      approved: parsed.approved ?? true,
      reason: parsed.reason ?? "",
      categories: parsed.categories ?? [],
      confidence: parsed.confidence ?? 0.5,
      tokensUsed,
    };
  } catch {
    // Fail closed: if we can't parse the moderation result, reject the content
    return { approved: false, reason: "Moderation result could not be parsed — content held for review", categories: ["parse_error"], confidence: 0, tokensUsed };
  }
}
