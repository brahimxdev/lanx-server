import { type DynamicModule, Module } from "@nestjs/common";
import { Redis } from "ioredis";
import { inject } from "vitest";
import { redisConfig, type RedisConfig } from "@/config/index.js";

export const connectTestRedis = (url: string = inject("redisUrl")): Redis =>
  new Redis(url, { maxRetriesPerRequest: 1 });

// Spec files run one at a time.
export const flushTestRedis = async (redis: Redis): Promise<void> => {
  await redis.flushdb();
};

export const TEST_THROTTLE_CONFIG = {
  keyPrefix: "lanx:throttle:",
  connectTimeoutMs: 1_000,
  commandTimeoutMs: 150,
  warnIntervalMs: 30_000,
} as const satisfies RedisConfig["throttle"];

export const TEST_REVOCATION_CONFIG = {
  keyPrefix: "lanx:auth:revoked-sid:",
  connectTimeoutMs: 1_000,
  commandTimeoutMs: 150,
  warnIntervalMs: 30_000,
} as const satisfies RedisConfig["revocation"];

export const testRedisConfigModule = (url: string = inject("redisUrl")): DynamicModule => {
  @Module({})
  class TestRedisConfigModule {}
  const config = {
    redisUrl: url,
    jobsRedisUrl: url,
    throttle: TEST_THROTTLE_CONFIG,
    revocation: TEST_REVOCATION_CONFIG,
  } as unknown as RedisConfig;
  return {
    module: TestRedisConfigModule,
    global: true,
    providers: [{ provide: redisConfig.KEY, useValue: config }],
    exports: [redisConfig.KEY],
  };
};
