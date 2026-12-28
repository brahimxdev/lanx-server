import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { invoicingMaintenanceQueue, type InvoicingMaintenanceQueue } from "./invoices.queue.js";

// The scheduler id is the identity, so restarts and extra workers don't add schedulers.
@Injectable()
export class InvoicingMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(invoicingMaintenanceQueue)
    private readonly producer: QueueProducer<InvoicingMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "invoicing-draft-due",
      { pattern: "10 * * * *", tz: "UTC" },
      { name: "draft-due-milestones", data: {} },
    );
    await this.producer.schedule(
      "invoicing-draft-completed",
      { pattern: "40 * * * *", tz: "UTC" },
      { name: "draft-completed-milestones", data: {} },
    );
    await this.producer.schedule(
      "invoicing-reconcile-pdf",
      { pattern: "*/15 * * * *", tz: "UTC" },
      { name: "reconcile-pdf", data: {} },
    );
  }
}
