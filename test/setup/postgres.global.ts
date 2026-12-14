import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";
import { applyMigrations } from "./migrations.js";

const POSTGRES_IMAGE = "postgres:18.4-alpine";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

// Set TEST_DATABASE_URL to use an existing throwaway database instead: every table is truncated.
export const setup = async (project: TestProject): Promise<void> => {
  let databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
    databaseUrl = container.getConnectionUri();
  }

  await applyMigrations(databaseUrl);
  project.provide("databaseUrl", databaseUrl);
};

export const teardown = async (): Promise<void> => {
  await container?.stop();
};
