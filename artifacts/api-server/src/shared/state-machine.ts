const VALID_TRANSITIONS: Record<string, string[]> = {
  draft: ["processing", "published", "deleted"],
  processing: ["published", "rejected", "deleted"],
  published: ["draft", "deleted"],
  rejected: ["draft", "deleted"],
  deleted: [],
};

export function isValidTransition(from: string, to: string): boolean {
  const allowed = VALID_TRANSITIONS[from];
  return allowed ? allowed.includes(to) : false;
}

export function assertValidTransition(from: string, to: string): void {
  if (!isValidTransition(from, to)) {
    throw new Error(`Invalid status transition: ${from} → ${to}`);
  }
}

export function getValidTransitions(from: string): string[] {
  return VALID_TRANSITIONS[from] || [];
}
