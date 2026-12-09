import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export const MIGRATIONS_FOLDER = join(import.meta.dirname, "../../src/core/database/migrations");

/** Applies the committed migrations from `migrationsFolder`, as `npm run db:migrate` does. */
export const applyMigrations = async (
  databaseUrl: string,
  migrationsFolder: string = MIGRATIONS_FOLDER,
): Promise<void> => {
  const db = drizzle({ connection: { connectionString: databaseUrl, max: 1 } });
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await db.$client.end();
  }
};
