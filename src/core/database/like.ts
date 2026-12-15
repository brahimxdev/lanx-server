import { type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

// \, % and _ are escaped, so 50% finds "50%" and not everything starting with "50".
export const toLikePattern = (q: string): string => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

// Drizzle's ilike() leaves ESCAPE off.
export const ilikeEscaped = (column: AnyPgColumn, pattern: string): SQL =>
  sql`${column} ILIKE ${pattern} ESCAPE '\\'`;
