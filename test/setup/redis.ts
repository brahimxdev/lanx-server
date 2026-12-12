import { type DynamicModule, Module } from "@nestjs/common";
import { Redis } from "ioredis";
import { inject } from "vitest";
import { redisConfig, type RedisConfig } from "@/config/index.js";

/** A client to the integration Redis the global setup started. */
export const connectTestRedis = (url: string = inject("redisUrl")): Redis =>
  new Redis(url, { maxRetriesPerRequest: 1 });

/** Empties the integration Redis (spec files run one at a time). */
export const flushTestRedis = async (redis: Redis): Promise<void> => {
  await redis.flushdb();
};

/** The `throttle` block of the real config, so tests count exactly like the app. */
export const TEST_THROTTLE_CONFIG = {
  keyPrefix: "lanx:throttle:",
  connectTimeoutMs: 1_000,
  commandTimeoutMs: 150,
  warnIntervalMs: 30_000,
} as const satisfies RedisConfig["throttle"];

/**
 * Stands in for `AppConfigModule` where only Redis is needed: provides `redisConfig` pointing
 * at `url`, so `ThrottlingModule` boots without the full environment.
 */
export const testRedisConfigModule = (url: string = inject("redisUrl")): DynamicModule => {
  @Module({})
  class TestRedisConfigModule {}
  const config = {
    redisUrl: url,
    jobsRedisUrl: url,
    throttle: TEST_THROTTLE_CONFIG,
  } as unknown as RedisConfig;
  return {
    module: TestRedisConfigModule,
    global: true,
    providers: [{ provide: redisConfig.KEY, useValue: config }],
    exports: [redisConfig.KEY],
  };
};
