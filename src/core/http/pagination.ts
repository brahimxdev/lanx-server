import { z } from "zod";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;
export const MAX_CURSOR_LENGTH = 512;

const CURSOR_VERSION = 1;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * `?limit=&cursor=`. Endpoints spread `.shape` into their own strict query schema:
 * `z.strictObject({ ...paginationQuery.shape, sort: ... })`. Query strings are strings, so `limit` is coerced.
 */
export const paginationQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuery>;

/** The body of every list endpoint: `{ data, nextCursor }`. */
export const listResponseSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export interface Page<T> {
  readonly data: T[];
  readonly nextCursor: string | null;
}

/** Where a page ends: the sort key of the last row (absent when the sort is `id` alone) and its id. */
export interface CursorPosition<K = string | number> {
  readonly key?: K | undefined;
  readonly id: string;
}

/**
 * An opaque cursor: base64url of `{"v":1,"s":"<sort>","k":<key>,"id":"<uuid>"}`.
 * Not signed: the owner filter always applies, so a forged cursor only moves within the caller's rows.
 */
export const encodeCursor = (sort: string, position: CursorPosition): string =>
  Buffer.from(
    JSON.stringify({ v: CURSOR_VERSION, s: sort, k: position.key, id: position.id }),
  ).toString("base64url");

/**
 * Decodes a cursor made by `encodeCursor` for the same `sort`. `keySchema` validates `k`; pass `null`
 * for sorts keyed on `id` alone. Anything else throws `INVALID_CURSOR` (400).
 */
export const decodeCursor = <K extends z.ZodType>(
  raw: string,
  sort: string,
  keySchema: K | null,
): { key: z.infer<K> | undefined; id: string } => {
  // A key-less sort refuses any `k`; a keyed one requires `k` to pass `keySchema`.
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

/**
 * Turns the `limit + 1` rows a keyset query fetched into a page. When there are more than `limit`,
 * the extra row is dropped and `nextCursor` is built from the last row kept; otherwise it is `null`.
 */
export const toPage = <T>(rows: T[], limit: number, cursorOf: (last: T) => string): Page<T> => {
  if (rows.length <= limit) return { data: rows, nextCursor: null };
  const data = rows.slice(0, limit);
  return { data, nextCursor: cursorOf(data[data.length - 1] as T) };
};
