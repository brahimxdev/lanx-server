import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { InvoicesMaintenanceService } from "./invoices-maintenance.service.js";
import { invoicingMaintenanceQueue, type InvoicingMaintenanceQueue } from "./invoices.queue.js";

@Processor(invoicingMaintenanceQueue.name, { concurrency: 1 })
export class InvoicingMaintenanceProcessor extends QueueProcessor<InvoicingMaintenanceQueue> {
  protected readonly definition = invoicingMaintenanceQueue;

  protected readonly handlers: JobHandlers<InvoicingMaintenanceQueue> = {
    "draft-due-milestones": (_data, { signal }) =>
      this.invoicesMaintenanceService.draftDueMilestones(signal),
    "draft-completed-milestones": (_data, { signal }) =>
      this.invoicesMaintenanceService.draftCompletedMilestones(signal),
  };

  constructor(private readonly invoicesMaintenanceService: InvoicesMaintenanceService) {
    super();
  }
}
