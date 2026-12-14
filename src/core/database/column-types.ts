import { sql } from "drizzle-orm";
import { check, customType } from "drizzle-orm/pg-core";

/**
 * Postgres `citext`: case-insensitive comparison and uniqueness, used for emails. The extension
 * is created by the `auth_users` migration.
 */
export const citext = customType<{ data: string }>({ dataType: () => "citext" });

/** `<table>_<column>_length_check`: `char_length(column) <= max`. */
export const maxLength = (table: string, column: string, value: unknown, max: number) =>
  check(`${table}_${column}_length_check`, sql`char_length(${value}) <= ${sql.raw(String(max))}`);
