export interface PaginatedResponse<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export function encodeCursor(value: string): string {
  return Buffer.from(JSON.stringify({ c: value })).toString("base64url");
}

export function decodeCursor(cursor: string): string | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
    return parsed.c || null;
  } catch {
    return null;
  }
}

export function buildPaginatedResponse<T>(
  rows: T[],
  limit: number,
  getCursorValue: (item: T) => string
): PaginatedResponse<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor =
    hasMore && data.length > 0 ? encodeCursor(getCursorValue(data[data.length - 1])) : null;
  return { data, nextCursor, hasMore };
}

export function parsePaginationParams(
  query: Record<string, unknown>,
  defaultLimit = 20,
  maxLimit = 100
): { limit: number; cursor: string | null } {
  let limit = defaultLimit;
  if (query.limit) {
    const parsed = parseInt(String(query.limit), 10);
    if (!isNaN(parsed) && parsed > 0) {
      limit = Math.min(parsed, maxLimit);
    }
  }
  const cursor = query.cursor ? decodeCursor(String(query.cursor)) : null;
  return { limit, cursor };
}
