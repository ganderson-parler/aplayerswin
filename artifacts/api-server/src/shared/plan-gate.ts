import { db } from "@workspace/db";
import { subscriptionPlans, userSubscriptions } from "@workspace/db/schema";
import { eq, and } from "drizzle-orm";

export interface PlanGateMap {
  topicToPlans: Map<string, number[]>;
  courseToPlans: Map<string, number[]>;
}

export async function buildPlanGateMap(): Promise<PlanGateMap> {
  const plans = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.isActive, true));

  const topicToPlans = new Map<string, number[]>();
  const courseToPlans = new Map<string, number[]>();

  for (const plan of plans) {
    if (plan.gatedTopicIds && plan.gatedTopicIds.length > 0) {
      for (const topicId of plan.gatedTopicIds) {
        const existing = topicToPlans.get(topicId) || [];
        existing.push(plan.id);
        topicToPlans.set(topicId, existing);
      }
    }
    if (plan.gatedCourseIds && plan.gatedCourseIds.length > 0) {
      for (const courseId of plan.gatedCourseIds) {
        const existing = courseToPlans.get(courseId) || [];
        existing.push(plan.id);
        courseToPlans.set(courseId, existing);
      }
    }
  }

  return { topicToPlans, courseToPlans };
}

export async function getUserActivePlanIds(userId: number): Promise<Set<number>> {
  const subs = await db.select({ planId: userSubscriptions.planId })
    .from(userSubscriptions)
    .where(and(
      eq(userSubscriptions.userId, userId),
      eq(userSubscriptions.status, "active"),
    ));
  return new Set(subs.map(s => s.planId));
}

export function hasAccessToGatedContent(
  requiredPlanIds: number[] | undefined,
  userPlanIds: Set<number>,
  isAdmin: boolean,
  hasComplimentaryAccess: boolean = false
): boolean {
  if (isAdmin) return true;
  if (hasComplimentaryAccess) return true;
  if (!requiredPlanIds || requiredPlanIds.length === 0) return true;
  return requiredPlanIds.some(pid => userPlanIds.has(pid));
}

export async function getPlanNamesForIds(planIds: number[]): Promise<string[]> {
  if (planIds.length === 0) return [];
  const plans = await db.select({ id: subscriptionPlans.id, name: subscriptionPlans.name })
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.isActive, true));
  const planMap = new Map(plans.map(p => [p.id, p.name]));
  return planIds.map(id => planMap.get(id)).filter(Boolean) as string[];
}
