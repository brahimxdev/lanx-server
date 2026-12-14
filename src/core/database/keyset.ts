import { type SQL, asc, desc, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export type KeysetDirection = "asc" | "desc";

/**
 * The columns a keyset page is ordered by. `key` is the sort expression (a column, or SQL such as
 * `lower(name)`); leave it out when the sort is `id` alone. `id` breaks ties and makes the order total.
 */
export interface KeysetColumns {
  readonly key?: AnyPgColumn | SQL | undefined;
  readonly id: AnyPgColumn;
}

/** A decoded cursor: the last row's sort key (absent for `id`-only sorts) and id. */
export interface KeysetCursor {
  readonly key?: string | number | undefined;
  readonly id: string;
}

/**
 * The `WHERE` condition for the rows after `cursor`: `(key, id) > ($k, $id)` (`<` when descending),
 * or `id > $id` when there is no sort key. Pair it with `keysetOrder` on the same columns.
 */
export const afterKey = (
  columns: KeysetColumns,
  direction: KeysetDirection,
  cursor: KeysetCursor,
): SQL => {
  const op = direction === "asc" ? sql.raw(">") : sql.raw("<");

  if (columns.key === undefined) return sql`${columns.id} ${op} ${cursor.id}`;
  if (cursor.key === undefined) {
    throw new Error("afterKey: the sort has a key, but the cursor has none");
  }
  return sql`(${columns.key}, ${columns.id}) ${op} (${cursor.key}, ${cursor.id})`;
};

/** The `ORDER BY` matching `afterKey`: `key, id`, both in `direction`. Spread into `.orderBy(...)`. */
export const keysetOrder = (columns: KeysetColumns, direction: KeysetDirection): SQL[] => {
  const by = direction === "asc" ? asc : desc;
  return columns.key === undefined ? [by(columns.id)] : [by(columns.key), by(columns.id)];
};
