export function assertArray<T = unknown>(value: unknown, label: string): T[] {
  if (Array.isArray(value)) return value as T[];
  // Skip warning on undefined/null — these are expected during initial loading
  // states (React Query, async fetches before resolution).
  if (value !== undefined && value !== null) {
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(
        `[api-shape] Expected an array for "${label}" but received ${typeof value}. Falling back to empty list.`,
        value,
      );
    }
  }
  return [];
}

export interface PaginatedList<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export function assertPaginatedList<T = any>(
  value: unknown,
  label: string,
): PaginatedList<T> {
  const obj = (value && typeof value === "object" ? (value as Record<string, unknown>) : null);
  const data = assertArray<T>(obj?.data, `${label}.data`);
  const nextCursor =
    obj && (typeof obj.nextCursor === "string" || obj.nextCursor === null)
      ? (obj.nextCursor as string | null)
      : null;
  const hasMore = obj && typeof obj.hasMore === "boolean" ? obj.hasMore : false;
  return { data, nextCursor, hasMore };
}
