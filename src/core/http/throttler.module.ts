import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { Redis } from "ioredis";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import { AppThrottlerGuard } from "./app-throttler.guard.js";
import { RedisThrottlerStorage } from "./redis-throttler-storage.js";
import { throttlerOptions } from "./throttling.js";

/** The storage on its own client to the cache Redis (`REDIS_URL`), closed on shutdown. */
@Module({
  providers: [
    {
      provide: RedisThrottlerStorage,
      inject: [redisConfig.KEY],
      useFactory: async (redisConfig: RedisConfig) => {
        const { throttle } = redisConfig;
        const client = new Redis(redisConfig.redisUrl, {
          connectionName: "lanx:throttle",
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 0,
          connectTimeout: throttle.connectTimeoutMs,
          commandTimeout: throttle.commandTimeoutMs,
        });
        const storage = new RedisThrottlerStorage(client, {
          keyPrefix: throttle.keyPrefix,
          warnIntervalMs: throttle.warnIntervalMs,
        });
        await storage.connect();
        return storage;
      },
    },
  ],
  exports: [RedisThrottlerStorage],
})
class ThrottlerStorageModule {}

/**
 * Rate limits for the api (not the worker): the sets in `throttling.ts`, counted in Redis.
 *
 * Guard order: the `user` set reads `request.user`, so import this module after the module
 * whose global guard authenticates (today `HttpCoreModule`'s `DevOwnerGuard`).
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerStorageModule],
      inject: [RedisThrottlerStorage],
      useFactory: throttlerOptions,
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: AppThrottlerGuard }],
})
export class ThrottlingModule {}
