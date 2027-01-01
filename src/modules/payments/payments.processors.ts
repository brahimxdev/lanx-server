import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import type { WebhookJob } from "./domain/webhook-event.js";
import { paymentsSyncQueue, type PaymentsSyncQueue } from "./payments.queue.js";

@Processor(paymentsSyncQueue.name, { concurrency: 4 })
export class PaymentsSyncProcessor extends QueueProcessor<PaymentsSyncQueue> {
  protected readonly definition = paymentsSyncQueue;

  protected readonly handlers: JobHandlers<PaymentsSyncQueue> = {
    "process-webhook-event": (event) => this.processWebhookEvent(event),
  };

  private async processWebhookEvent(event: WebhookJob): Promise<void> {
    const { eventId, type, accountId, objectId } = event;
    this.logger.log("Received webhook event", { eventId, type, accountId, objectId });
  }
}
