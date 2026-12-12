import { Processor } from "@nestjs/bullmq";
import { OutboxDeadLetters, OutboxInbox } from "@nestjs/outbox";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { DEAD_LETTER_RETENTION_MS, INBOX_RETENTION_MS } from "./outbox-default-options.js";
import {
  outboxMaintenanceQueue,
  type OutboxMaintenanceQueue,
  type OutboxPruneResult,
} from "./outbox-maintenance.queue.js";

@Processor(outboxMaintenanceQueue.name)
export class OutboxMaintenanceProcessor extends QueueProcessor<OutboxMaintenanceQueue> {
  protected readonly definition = outboxMaintenanceQueue;

  protected readonly handlers: JobHandlers<OutboxMaintenanceQueue> = {
    prune: () => this.prune(),
  };

  constructor(
    private readonly inbox: OutboxInbox,
    private readonly deadLetters: OutboxDeadLetters,
    private readonly clock: Clock,
  ) {
    super();
  }

  async prune(): Promise<OutboxPruneResult> {
    const inboxEntries = await this.inbox.prune(INBOX_RETENTION_MS);
    const deadLetters = await this.deadLetters.purge({
      failedBefore: this.clock.now().getTime() - DEAD_LETTER_RETENTION_MS,
    });
    this.logger.log(`Pruned ${inboxEntries} inbox entries and ${deadLetters} dead letters`);
    return { inboxEntries, deadLetters };
  }
}
