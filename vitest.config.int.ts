import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

const envFile = join(import.meta.dirname, ".env");
// Only this variable: the rest of .env points at real services.
const chromiumPath =
  process.env.PDF_CHROMIUM_PATH ??
  (existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")).PDF_CHROMIUM_PATH : undefined);

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: "./",
    include: ["**/*.int.spec.ts"],
    // Starts Postgres (Testcontainers, or TEST_DATABASE_URL) and applies the migrations once;
    // starts Redis (Testcontainers, or TEST_REDIS_URL).
    globalSetup: ["./test/setup/postgres.global.ts", "./test/setup/redis.global.ts"],
    // Spec files share one database and one Redis, and empty them between tests.
    fileParallelism: false,
    hookTimeout: 120_000,
    env: chromiumPath === undefined ? {} : { PDF_CHROMIUM_PATH: chromiumPath },
  },
});
