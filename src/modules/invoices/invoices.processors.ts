import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { InvoicePdfService, InvoicePdfTooLargeError } from "./invoice-pdf.service.js";
import { InvoicesMaintenanceService } from "./invoices-maintenance.service.js";
import {
  invoicingMaintenanceQueue,
  type InvoicingMaintenanceQueue,
  invoicingQueue,
  type InvoicingQueue,
} from "./invoices.queue.js";

@Processor(invoicingQueue.name, { concurrency: 1 })
export class InvoicingProcessor extends QueueProcessor<InvoicingQueue> {
  protected readonly definition = invoicingQueue;

  protected readonly handlers: JobHandlers<InvoicingQueue> = {
    "render-invoice-pdf": ({ invoiceId }, { signal }) =>
      this.invoicePdfService.render(invoiceId, signal),
  };

  constructor(private readonly invoicePdfService: InvoicePdfService) {
    super();
  }

  protected override isPermanent(error: unknown): boolean {
    return error instanceof InvoicePdfTooLargeError;
  }
}

@Processor(invoicingMaintenanceQueue.name, { concurrency: 1 })
export class InvoicingMaintenanceProcessor extends QueueProcessor<InvoicingMaintenanceQueue> {
  protected readonly definition = invoicingMaintenanceQueue;

  protected readonly handlers: JobHandlers<InvoicingMaintenanceQueue> = {
    "draft-due-milestones": (_data, { signal }) =>
      this.invoicesMaintenanceService.draftDueMilestones(signal),
    "draft-completed-milestones": (_data, { signal }) =>
      this.invoicesMaintenanceService.draftCompletedMilestones(signal),
    "reconcile-pdf": () => this.invoicePdfService.reconcile(this.clock.now()),
  };

  constructor(
    private readonly invoicesMaintenanceService: InvoicesMaintenanceService,
    private readonly invoicePdfService: InvoicePdfService,
    private readonly clock: Clock,
  ) {
    super();
  }
}
