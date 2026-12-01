import { type DynamicModule, Inject, Module, type FactoryProvider } from "@nestjs/common";
import { BullModule, getQueueToken } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import type { QueueDefinition } from "./queue-definition.js";
import { CompletedJobs } from "./completed-jobs.js";
import { QueueProducer } from "./queue-producer.js";
import {
  DEFAULT_JOB_OPTIONS,
  QUEUE_CONNECT_TIMEOUT_MS,
  QUEUE_PREFIX,
} from "./queue-default-options.js";

export type QueueRole = "api" | "worker";

export const getProducerToken = (definition: QueueDefinition): string =>
  `QueueProducer:${definition.name}`;

export const InjectProducer = (definition: QueueDefinition) => Inject(getProducerToken(definition));

@Module({})
export class QueueCoreModule {
  static forRoot(role: QueueRole): DynamicModule {
    return {
      module: QueueCoreModule,
      global: true,
      imports: [
        BullModule.forRootAsync({
          inject: [redisConfig.KEY],
          useFactory: (redis: RedisConfig) => ({
            prefix: QUEUE_PREFIX,
            connection: {
              url: redis.jobsRedisUrl,
              connectionName: `lanx:${role}`,
              connectTimeout: QUEUE_CONNECT_TIMEOUT_MS,
              ...(role === "api"
                ? { enableOfflineQueue: false, maxRetriesPerRequest: 1 }
                : { enableOfflineQueue: true, maxRetriesPerRequest: null }),
            },
            defaultJobOptions: DEFAULT_JOB_OPTIONS,
          }),
        }),
      ],
      providers: role === "worker" ? [CompletedJobs] : [],
      exports: role === "worker" ? [CompletedJobs] : [],
    };
  }
}

@Module({})
export class QueueModule {
  static register(...definitions: QueueDefinition[]): DynamicModule {
    const producers = definitions.map(
      (definition): FactoryProvider<QueueProducer<QueueDefinition>> => ({
        provide: getProducerToken(definition),
        inject: [getQueueToken(definition.name)],
        useFactory: (queue: Queue) => new QueueProducer(definition, queue),
      }),
    );

    return {
      module: QueueModule,
      imports: [
        BullModule.registerQueue(
          ...definitions.map(({ name, defaultJobOptions }) => ({
            name,
            defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, ...defaultJobOptions },
          })),
        ),
      ],
      providers: producers,
      exports: producers.map(({ provide }) => provide),
    };
  }
}
