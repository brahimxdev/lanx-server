import { Module } from "@nestjs/common";
import { TerminusModule } from "@nestjs/terminus";
import { appConfig, type AppConfig, redisConfig, type RedisConfig } from "@/config/index.js";
import { HealthController } from "./health.controller.js";
import { CACHE_REDIS_PROBE, HealthIndicators, JOBS_REDIS_PROBE } from "./health.indicators.js";
import { RedisProbe } from "./redis-probe.js";

/**
 * `/health/live` and `/health/ready`, api only. After SIGTERM, readiness answers 503
 * (`shutting_down`) for `SHUTDOWN_DRAIN_MS` before Nest closes, so the load balancer stops
 * routing to the instance first.
 */
@Module({
  imports: [
    TerminusModule.forRootAsync({
      inject: [appConfig.KEY],
      useFactory: (app: AppConfig) => ({ gracefulShutdownTimeoutMs: app.shutdownDrainMs }),
    }),
  ],
  controllers: [HealthController],
  providers: [
    HealthIndicators,
    {
      provide: CACHE_REDIS_PROBE,
      inject: [redisConfig.KEY],
      useFactory: (redis: RedisConfig) => RedisProbe.connect(redis.redisUrl, "cache"),
    },
    {
      provide: JOBS_REDIS_PROBE,
      inject: [redisConfig.KEY],
      useFactory: (redis: RedisConfig) => RedisProbe.connect(redis.jobsRedisUrl, "jobs"),
    },
  ],
})
export class HealthModule {}
