import { type DynamicModule, Logger, Module } from "@nestjs/common";
import { CacheModule } from "@nestjs/cache-manager";
import { createKeyv, defaultReconnectStrategy } from "@keyv/redis";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import { CacheService } from "./cache.service.js";
import { throttledWarn } from "@/core/observability/throttled-log.js";

export type CacheRole = "api" | "worker";

@Module({})
export class AppCacheModule {
  static forRoot(role: CacheRole): DynamicModule {
    return {
      module: AppCacheModule,
      global: true,
      imports: [
        CacheModule.registerAsync({
          inject: [redisConfig.KEY],
          useFactory: (redis: RedisConfig) => {
            const { cache } = redis;

            const store = createKeyv(
              {
                url: redis.redisUrl,
                name: `lanx:${role}`,
                disableOfflineQueue: true,
                socket: {
                  connectTimeout: cache.connectTimeoutMs,

                  reconnectStrategy: defaultReconnectStrategy,
                },
              },
              {
                namespace: cache.namespace,
                throwOnConnectError: false,
                connectionTimeout: cache.connectTimeoutMs,
              },
            );
            const warn = throttledWarn(new Logger(`Cache:${role}`), cache.breakerCooldownMs);
            store.on("error", (err: unknown) => warn("Redis cache error", err));

            return { stores: [store], ttl: cache.defaultTtlMs };
          },
        }),
      ],
      providers: [CacheService],
      exports: [CacheService],
    };
  }
}
