import { type DynamicModule, type FactoryProvider, Module } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { OutboxModule, OutboxStorage } from "@nestjs/outbox";
import { fromDrizzle, PostgresOutboxStore } from "@nestjs/outbox/postgres";
import type { Database } from "@/core/database/database.types.js";
import { QueueModule } from "@/core/queues/index.js";
import { DomainEvents } from "./domain-events.js";
import { OUTBOX_RELAY_OPTIONS, OUTBOX_RETRY_OPTIONS } from "./outbox-default-options.js";
import { outboxMaintenanceQueue } from "./outbox-maintenance.queue.js";
import { OutboxMaintenanceProcessor } from "./outbox-maintenance.processor.js";
import { OutboxMaintenanceScheduler } from "./outbox-maintenance.scheduler.js";

export type OutboxRole = "api" | "worker";

const outboxStoreProvider: FactoryProvider<PostgresOutboxStore> = {
  provide: PostgresOutboxStore,
  inject: [getDrizzleToken(), OutboxStorage],
  useFactory: (db: Database, storage: OutboxStorage) =>
    new PostgresOutboxStore({ executor: fromDrizzle(db), migrate: false }, storage),
};

@Module({})
export class OutboxCoreModule {
  static forRoot(role: OutboxRole): DynamicModule {
    const isWorker = role === "worker";
    return {
      module: OutboxCoreModule,
      global: true,
      imports: [
        OutboxModule.forRoot({
          relay: { ...OUTBOX_RELAY_OPTIONS, enabled: isWorker },
          retry: OUTBOX_RETRY_OPTIONS,
        }),
        ...(isWorker ? [QueueModule.register(outboxMaintenanceQueue)] : []),
      ],
      providers: [
        outboxStoreProvider,
        DomainEvents,
        ...(isWorker ? [OutboxMaintenanceProcessor, OutboxMaintenanceScheduler] : []),
      ],
      exports: [DomainEvents],
    };
  }
}
