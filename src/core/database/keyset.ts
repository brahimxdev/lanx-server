import { type SQL, asc, desc, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

export type KeysetDirection = "asc" | "desc";

// id breaks ties and makes the order total.
export interface KeysetColumns {
  readonly key?: AnyPgColumn | SQL | undefined;
  readonly id: AnyPgColumn;
}

export interface KeysetCursor {
  readonly key?: string | number | undefined;
  readonly id: string;
}

// Pair with keysetOrder on the same columns.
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

export const keysetOrder = (columns: KeysetColumns, direction: KeysetDirection): SQL[] => {
  const by = direction === "asc" ? asc : desc;
  return columns.key === undefined ? [by(columns.id)] : [by(columns.key), by(columns.id)];
};
