import { type DynamicModule, Module } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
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

/**
 * Empties every application table and the outbox's messages, dead letters and inbox, keeping
 * the schema, drizzle's migration journal and the outbox's schema version.
 */
export const truncateAllTables = async (db: TestDatabase): Promise<void> => {
  const { rows } = await db.execute<{ name: string }>(
    sql`select quote_ident(schemaname) || '.' || quote_ident(tablename) as name from pg_tables
        where schemaname = 'public'
           or (schemaname = 'nest_outbox' and tablename <> 'migrations')`,
  );
  if (rows.length === 0) return;
  await db.execute(sql.raw(`truncate table ${rows.map((row) => row.name).join(", ")} cascade`));
};

/** Stands in for `DatabaseModule` in a testing module: the app's Drizzle token, bound to `db`. */
export const testDatabaseModule = (db: TestDatabase): DynamicModule => {
  @Module({})
  class TestDatabaseModule {}
  return {
    module: TestDatabaseModule,
    global: true,
    providers: [{ provide: getDrizzleToken(), useValue: db }],
    exports: [getDrizzleToken()],
  };
};
