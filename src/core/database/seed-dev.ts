import { Logger } from "@nestjs/common";
import { PasswordHasher } from "@nestjs/authentication";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { dbEnvSchema } from "@/config/database.config.js";
import { parseEnv } from "@/config/parse-env.js";
import { businessProfiles, users } from "@/modules/users/users.tables.js";


if (process.env.NODE_ENV === "production") {
  console.error("seed-dev refuses to run with NODE_ENV=production");
  process.exit(1);
}

try {
  process.loadEnvFile();
} catch {}

const logger = new Logger("SeedDev");

const email = process.env.DEV_USER_EMAIL ?? "dev@lanx.test";
const password = process.env.DEV_USER_PASSWORD ?? "DevPassword123!";

const env = parseEnv(dbEnvSchema, "seed-dev");
const db = drizzle({
  connection: { connectionString: env.DB_URL, application_name: "lanx:seed-dev", max: 1 },
});

try {
  const passwordHash = await new PasswordHasher().hash(password);

  const [user] = await db
    .insert(users)
    .values({
      email,
      firstName: "Dev",
      lastName: "User",
      passwordHash,
      emailVerifiedAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        passwordHash,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
      },
    })
    .returning({ id: users.id });

  await db
    .insert(businessProfiles)
    .values({ ownerId: user!.id, businessName: "Dev Studio", country: "US" })
    .onConflictDoNothing();

  logger.log(`Verified dev user ready: ${email} / ${password} (id ${user!.id})`);
} catch (err) {
  logger.error("Seeding dev user failed", err instanceof Error ? err.stack : String(err));
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
