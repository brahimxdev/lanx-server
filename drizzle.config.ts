import { defineConfig } from "drizzle-kit";

try {
  process.loadEnvFile();
} catch {}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/core/database/schema.ts",
  out: "./src/core/database/migrations",
  dbCredentials: { url: process.env.DB_URL ?? "" },
  strict: true,
});
