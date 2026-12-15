import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Logger } from "@nestjs/common";
import { dbEnvSchema } from "@/config/database.config.js";
import { parseEnv } from "@/config/parse-env.js";

if (process.env.NODE_ENV !== "production") {
  try {
    process.loadEnvFile();
  } catch {}
}

const migrationsFolder = join(import.meta.dirname, "migrations");

const logger = new Logger("Migrate");

const env = parseEnv(dbEnvSchema, "migrate");
const db = drizzle({
  connection: {
    connectionString: env.DB_URL,
    application_name: "lanx:migrate",
    max: 1,
  },
});

try {
  const migrations = readMigrationFiles({ migrationsFolder });
  if (migrations.length === 0) {
    throw new Error(
      `No migrations found in ${migrationsFolder}. Run "npm run db:generate" and commit the result.`,
    );
  }

  logger.log(
    `Applying ${migrations.length} migration(s) from ${migrationsFolder} (already-applied ones are skipped)...`,
  );
  await migrate(db, { migrationsFolder });
  logger.log("Migrations applied.");
} catch (err) {
  logger.error("Migration failed", err instanceof Error ? err.stack : String(err));
  process.exitCode = 1;
} finally {
  await db.$client.end();
}



// dNOyA5oxvjNsERBNbyKV6dDIgYCfxBWT

