import { z } from "zod";
import { parseEnv } from "./parse-env.js";
import { registerAs, type ConfigType } from "@nestjs/config";
import { CONFIRMATION_CODE_TTL_SECONDS } from "./constant.js";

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
    ttlSeconds: {
      confirmationCode: CONFIRMATION_CODE_TTL_SECONDS,
      issuanceWindow: 15 * 60,
    },

    limits: {
      maxIssuancePerWindow: 3,
    },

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
  } as const;
});

export type RedisConfig = ConfigType<typeof redisConfig>;
