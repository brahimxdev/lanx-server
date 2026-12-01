import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { Redis } from "ioredis";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import { throttledWarn } from "@/core/observability/throttled-log.js";
import {
  COMPLETED_JOB_TTL_MS,
  QUEUE_CONNECT_TIMEOUT_MS,
  QUEUE_ERROR_LOG_INTERVAL_MS,
  QUEUE_PREFIX,
} from "./queue-default-options.js";

@Injectable()
export class CompletedJobs implements OnApplicationShutdown {
  private readonly redis: Redis;

  constructor(@Inject(redisConfig.KEY) config: RedisConfig) {
    this.redis = new Redis(config.jobsRedisUrl, {
      connectionName: "lanx:worker:completed-jobs",
      connectTimeout: QUEUE_CONNECT_TIMEOUT_MS,
      maxRetriesPerRequest: 3,
    });
    this.redis.on(
      "error",
      throttledWarn(new Logger(CompletedJobs.name), QUEUE_ERROR_LOG_INTERVAL_MS),
    );
  }

  async has(queue: string, jobId: string): Promise<boolean> {
    return (await this.redis.exists(this.key(queue, jobId))) === 1;
  }

  async mark(queue: string, jobId: string): Promise<void> {
    await this.redis.set(this.key(queue, jobId), "1", "PX", COMPLETED_JOB_TTL_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }

  private key(queue: string, jobId: string): string {
    return `${QUEUE_PREFIX}:${queue}:completed:${jobId}`;
  }
}
