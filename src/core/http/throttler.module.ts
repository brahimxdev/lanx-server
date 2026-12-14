import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { Redis } from "ioredis";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import { AppThrottlerGuard } from "./app-throttler.guard.js";
import { RedisThrottlerStorage } from "./redis-throttler-storage.js";
import { throttlerOptions } from "./throttling.js";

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

// Import after AuthModule: the user set reads request.user, which its global guard sets.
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
