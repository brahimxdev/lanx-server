import { type DynamicModule, Module } from "@nestjs/common";
import { IdempotencyModule, type IdempotencyModuleOptions } from "@nestjs/idempotency";
import type { AuthenticatedUser } from "@/core/http/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { DrizzleIdempotencyStore } from "./drizzle-idempotency.store.js";
import { idempotencyMaintenanceQueue } from "./idempotency-maintenance.queue.js";
import { IdempotencyMaintenanceProcessor } from "./idempotency-maintenance.processor.js";
import { IdempotencyMaintenanceScheduler } from "./idempotency-maintenance.scheduler.js";

export type IdempotencyRole = "api" | "worker";

export const IDEMPOTENCY_OPTIONS = {
  // A key from user A never replays for user B. Public routes (04+) pass their own `scope`.
  scope: (req: { user?: AuthenticatedUser }) => req.user?.id,
  storeIf: (status: number) => status < 400,
  allowInMemoryStorage: false,
} satisfies IdempotencyModuleOptions;

@Module({})
export class IdempotencyCoreModule {
  static forRoot(role: IdempotencyRole): DynamicModule {
    if (role === "worker") {
      return {
        module: IdempotencyCoreModule,
        global: true,
        imports: [QueueModule.register(idempotencyMaintenanceQueue)],
        providers: [
          DrizzleIdempotencyStore,
          IdempotencyMaintenanceProcessor,
          IdempotencyMaintenanceScheduler,
        ],
      };
    }
    return {
      module: IdempotencyCoreModule,
      global: true,
      imports: [IdempotencyModule.forRoot(IDEMPOTENCY_OPTIONS)],
      providers: [DrizzleIdempotencyStore],
    };
  }
}
