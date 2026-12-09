import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { inject } from "vitest";
import { relations } from "@/core/database/relations.js";

/** A connection to the integration database the global setup migrated. */
export const connectTestDatabase = () =>
  drizzle({ connection: { connectionString: inject("databaseUrl"), max: 4 }, relations });

/** The app's `Database`, plus the pool behind it so a test can close it. */
export type TestDatabase = ReturnType<typeof connectTestDatabase>;

export const closeTestDatabase = async (db: TestDatabase): Promise<void> => {
  await db.$client.end();
};

/** Empties every application table, keeping the schema and drizzle's migration journal. */
export const truncateAllTables = async (db: TestDatabase): Promise<void> => {
  const { rows } = await db.execute<{ name: string }>(
    sql`select quote_ident(tablename) as name from pg_tables where schemaname = 'public'`,
  );
  if (rows.length === 0) return;
  await db.execute(sql.raw(`truncate table ${rows.map((row) => row.name).join(", ")} cascade`));
};
