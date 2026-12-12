import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { DrizzleIdempotencyStore } from "./drizzle-idempotency.store.js";
import {
  idempotencyMaintenanceQueue,
  type IdempotencyMaintenanceQueue,
  type IdempotencyPruneResult,
} from "./idempotency-maintenance.queue.js";

export const PRUNE_BATCH_SIZE = 500;

@Processor(idempotencyMaintenanceQueue.name)
export class IdempotencyMaintenanceProcessor extends QueueProcessor<IdempotencyMaintenanceQueue> {
  protected readonly definition = idempotencyMaintenanceQueue;

  protected readonly handlers: JobHandlers<IdempotencyMaintenanceQueue> = {
    prune: () => this.prune(),
  };

  constructor(private readonly store: DrizzleIdempotencyStore) {
    super();
  }

  /** Deletes expired keys in batches until none are left. Idempotent: nothing left, nothing done. */
  async prune(): Promise<IdempotencyPruneResult> {
    let deleted = 0;
    for (;;) {
      const batch = await this.store.prune(PRUNE_BATCH_SIZE);
      if (batch === 0) break;
      deleted += batch;
    }
    this.logger.log(`Pruned ${deleted} expired idempotency keys`);
    return { deleted };
  }
}
