import { getAnthropicClient, isAIConfigured } from "@workspace/integrations-anthropic-ai";
import { db } from "@workspace/db";
import { aiAgents, aiAgentActivityLog, aiAgentTemplates } from "@workspace/db/schema";
import { eq, and, sql } from "drizzle-orm";

const MODEL = "claude-sonnet-4-5";

interface AgentProcessResult {
  agentId: string;
  action: string;
  success: boolean;
  output?: string;
  tokensUsed?: number;
  durationMs?: number;
  error?: string;
}

// Process a single agent's task based on its capabilities
export async function processAgent(agentId: string): Promise<AgentProcessResult[]> {
  const client = getAnthropicClient();
  if (!client) return [{ agentId, action: "check", success: false, error: "AI not configured" }];

  const [agent] = await db
    .select()
    .from(aiAgents)
    .where(and(eq(aiAgents.id, agentId), eq(aiAgents.status, "active")))
    .limit(1);

  if (!agent) return [{ agentId, action: "check", success: false, error: "Agent not found or inactive" }];

  // Check daily rate limit
  if (agent.cardsCreatedToday >= agent.maxCardsPerDay) {
    return [{ agentId, action: "rate_limit", success: false, error: "Daily card limit reached" }];
  }

  const [template] = await db
    .select()
    .from(aiAgentTemplates)
    .where(eq(aiAgentTemplates.id, agent.templateId))
    .limit(1);

  if (!template) return [{ agentId, action: "check", success: false, error: "Template not found" }];

  const capabilities = template.capabilities || [];
  const results: AgentProcessResult[] = [];

  let cardsMade = agent.cardsCreatedToday;
  for (const capability of capabilities) {
    const start = Date.now();
    try {
      const systemPrompt = agent.systemPrompt || template.defaultSystemPrompt || "";
      let userPrompt = "";
      let action = capability;

      switch (capability) {
        case "content_summary":
          userPrompt = "Generate a brief community digest summarizing recent activity and trends. Keep it motivational and engaging for the Lions Not Sheep Brotherhood.";
          action = "create_card";
          if (cardsMade >= agent.maxCardsPerDay) {
            results.push({ agentId, action, success: false, error: "Daily card limit reached" });
            continue;
          }
          break;
        case "moderation":
          userPrompt = "Review the community feed for any content that may violate guidelines. Provide a brief moderation report.";
          action = "moderate";
          break;
        case "welcome":
          userPrompt = "Write a warm welcome message for new members joining the Lions Not Sheep Brotherhood. Be authentic, motivational, and encourage them to introduce themselves.";
          action = "create_card";
          if (cardsMade >= agent.maxCardsPerDay) {
            results.push({ agentId, action, success: false, error: "Daily card limit reached" });
            continue;
          }
          break;
        case "faq":
          userPrompt = "Based on common community questions, generate a helpful FAQ response about the Brotherhood's values, resources, and how to get the most out of membership.";
          action = "create_card";
          if (cardsMade >= agent.maxCardsPerDay) {
            results.push({ agentId, action, success: false, error: "Daily card limit reached" });
            continue;
          }
          break;
        default:
          continue;
      }

      const message = await client.messages.create({
        model: MODEL,
        max_tokens: 8192,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });

      const block = message.content[0];
      const output = block.type === "text" ? block.text : "";
      const tokensUsed = (message.usage?.input_tokens || 0) + (message.usage?.output_tokens || 0);
      const durationMs = Date.now() - start;

      // Log the activity
      await db.insert(aiAgentActivityLog).values({
        agentId,
        action,
        input: userPrompt.slice(0, 500),
        output: output.slice(0, 2000),
        tokensUsed,
        durationMs,
        success: true,
      });

      // Increment daily counter atomically for card-creating actions
      if (action === "create_card") {
        await db
          .update(aiAgents)
          .set({ cardsCreatedToday: sql`${aiAgents.cardsCreatedToday} + 1` })
          .where(eq(aiAgents.id, agentId));
        cardsMade++;
      }

      results.push({ agentId, action, success: true, output: output.slice(0, 500), tokensUsed, durationMs });
    } catch (err: unknown) {
      const durationMs = Date.now() - start;
      const errorMsg = err instanceof Error ? err.message : "Unknown error";

      await db.insert(aiAgentActivityLog).values({
        agentId,
        action: capability,
        input: capability,
        output: errorMsg,
        durationMs,
        success: false,
      });

      // Mark agent as error if too many failures
      await db.update(aiAgents).set({ status: "error" }).where(eq(aiAgents.id, agentId));

      results.push({ agentId, action: capability, success: false, error: errorMsg, durationMs });
    }
  }

  return results;
}

// Process all active agents
export async function processAllAgents(): Promise<AgentProcessResult[]> {
  if (!isAIConfigured()) return [];

  const agents = await db
    .select({ id: aiAgents.id })
    .from(aiAgents)
    .where(eq(aiAgents.status, "active"));

  const allResults: AgentProcessResult[] = [];
  for (const agent of agents) {
    const results = await processAgent(agent.id);
    allResults.push(...results);
  }

  return allResults;
}
