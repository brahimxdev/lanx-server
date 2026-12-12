import { defineConfig } from "vitest/config";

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
  },
});
