import { z } from "zod";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;
export const MAX_CURSOR_LENGTH = 512;

const CURSOR_VERSION = 1;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

// Query strings are strings, so limit is coerced.
export const paginationQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuery>;

export const listResponseSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export interface Page<T> {
  readonly data: T[];
  readonly nextCursor: string | null;
}

export interface CursorPosition<K = string | number> {
  readonly key?: K | undefined;
  readonly id: string;
}

// Not signed: the owner filter always applies, so a forged cursor only moves within the caller's rows.
export const encodeCursor = (sort: string, position: CursorPosition): string =>
  Buffer.from(
    JSON.stringify({ v: CURSOR_VERSION, s: sort, k: position.key, id: position.id }),
  ).toString("base64url");

export const decodeCursor = <K extends z.ZodType>(
  raw: string,
  sort: string,
  keySchema: K | null,
): { key: z.infer<K> | undefined; id: string } => {
  const key: z.ZodType = keySchema ?? z.never().optional();
  const payloadSchema = z.strictObject({
    v: z.literal(CURSOR_VERSION),
    s: z.literal(sort),
    k: key,
    id: z.uuid(),
  });

  if (!BASE64URL.test(raw)) throw new AppException(PlatformErrors.INVALID_CURSOR);

  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch (err) {
    throw new AppException(PlatformErrors.INVALID_CURSOR, { cause: err });
  }

  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success) throw new AppException(PlatformErrors.INVALID_CURSOR);
  return { key: parsed.data.k as z.infer<K> | undefined, id: parsed.data.id };
};

export const toPage = <T>(rows: T[], limit: number, cursorOf: (last: T) => string): Page<T> => {
  if (rows.length <= limit) return { data: rows, nextCursor: null };
  const data = rows.slice(0, limit);
  return { data, nextCursor: cursorOf(data[data.length - 1] as T) };
};
