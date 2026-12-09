import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: "./",
    include: ["**/*.int.spec.ts"],
    // Starts Postgres (Testcontainers, or TEST_DATABASE_URL) and applies the migrations once.
    globalSetup: ["./test/setup/postgres.global.ts"],
    // Spec files share one database and truncate it between tests.
    fileParallelism: false,
    hookTimeout: 120_000,
  },
});
