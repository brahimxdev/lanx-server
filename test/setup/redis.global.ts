import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import type { TestProject } from "vitest/node";

/** The image `docker-compose.yml` runs. */
export const REDIS_IMAGE = "redis:8.8-alpine";

declare module "vitest" {
  export interface ProvidedContext {
    redisUrl: string;
  }
}

let container: StartedRedisContainer | undefined;

/**
 * Starts one Redis container for the integration run. Set `TEST_REDIS_URL` to use an existing,
 * throwaway Redis instead (no Docker needed): the tests flush it.
 */
export const setup = async (project: TestProject): Promise<void> => {
  let redisUrl = process.env.TEST_REDIS_URL;
  if (!redisUrl) {
    container = await new RedisContainer(REDIS_IMAGE).start();
    redisUrl = container.getConnectionUrl();
  }
  project.provide("redisUrl", redisUrl);
};

export const teardown = async (): Promise<void> => {
  await container?.stop();
};
