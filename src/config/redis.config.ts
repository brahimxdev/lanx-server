import { z } from "zod";
import { parseEnv } from "./parse-env.js";
import { registerAs, type ConfigType } from "@nestjs/config";

const redisEnvSchema = z.object({
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Separate instance for BullMQ (needs a noeviction policy).
  JOBS_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
});

export const redisConfig = registerAs("redis", () => {
  const env = parseEnv(redisEnvSchema, "redis");

  return {
    redisUrl: env.REDIS_URL,
    jobsRedisUrl: env.JOBS_REDIS_URL,
    cache: {
      // Key prefix ("cache:cats:v1:<id>"), so cache keys never collide with
      // other data on this instance and clearing the cache can't touch it.
      namespace: "cache",
      // Used when a caller doesn't pass a TTL. Never "forever": a key whose
      // invalidation was missed (Redis blipped during a delete) must still expire.
      defaultTtlMs: 60 * 1000,
      ttlMs: {
        cat: 5 * 60 * 1000,
        userProfile: 5 * 60 * 1000,
        lookupData: 24 * 60 * 60 * 1000,
      },
      operationTimeoutMs: 150,
      breakerCooldownMs: 5_000,
      connectTimeoutMs: 1_000,
    },
    throttle: {
      // Rate-limit counters ("lanx:throttle:<set>:<sha256>"). On the cache instance: an
      // `allkeys-lru` eviction only loosens a limit, never tightens it.
      keyPrefix: "lanx:throttle:",
      connectTimeoutMs: 1_000,
      // A slow or paused Redis must not hold requests up: fail open after this.
      commandTimeoutMs: 150,
      // One "failing open" warning per interval while Redis is unreachable.
      warnIntervalMs: 30_000,
    },
  } as const;
});

export type RedisConfig = ConfigType<typeof redisConfig>;
