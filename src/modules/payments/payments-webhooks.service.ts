import { Injectable, Logger } from "@nestjs/common";
import { InjectProducer, JobAlreadyFailedError, type QueueProducer } from "@/core/queues/index.js";
import { jobFor } from "./domain/webhook-event.js";
import { paymentsSyncQueue, type PaymentsSyncQueue } from "./payments.queue.js";

@Injectable()
export class PaymentsWebhooksService {
  private readonly logger = new Logger(PaymentsWebhooksService.name);

  constructor(
    @InjectProducer(paymentsSyncQueue)
    private readonly paymentsSync: QueueProducer<PaymentsSyncQueue>,
  ) {}

  async receive(eventId: string, event: unknown): Promise<void> {
    const job = jobFor(event);
    if (!job) {
      const type = (event as { type?: unknown } | null)?.type;
      this.logger.log("Ignored webhook event", { eventId, type });
      return;
    }

    try {
      await this.paymentsSync.enqueue("process-webhook-event", job, { idempotencyKey: eventId });
    } catch (err) {
      // Delivering it again can't help: reconciliation picks the change up.
      if (!(err instanceof JobAlreadyFailedError)) throw err;
      this.logger.warn("Webhook event already failed processing", { eventId, type: job.type });
    }
  }
}
