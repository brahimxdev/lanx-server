import { Injectable, Logger } from "@nestjs/common";
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  type OutboxHandlerContext,
} from "@nestjs/outbox";
import { parseTopicPayload, traceIdOf } from "@/core/outbox/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import { milestoneCompleted } from "@/modules/projects/projects.events.js";
import { isPermanentDraftFailure } from "./domain/auto-invoice.js";
import { InvoiceMailService } from "./invoice-mail.service.js";
import { invoiceDrafted, invoiceSent } from "./invoices.events.js";
import { invoicingQueue, type InvoicingQueue } from "./invoices.queue.js";
import { InvoicesService } from "./invoices.service.js";

@Injectable()
export class InvoicesHandlers {
  private readonly logger = new Logger(InvoicesHandlers.name);

  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly invoiceMail: InvoiceMailService,
    @InjectProducer(invoicingQueue)
    private readonly invoicingProducer: QueueProducer<InvoicingQueue>,
  ) {}

  @OnOutboxMessage(milestoneCompleted.name, { consumer: "invoices.draft-from-milestone" })
  async onMilestoneCompleted(raw: unknown): Promise<void> {
    const { milestoneId, ownerId } = parseTopicPayload(milestoneCompleted, raw);
    try {
      await this.invoicesService.draftForMilestone(ownerId, milestoneId, "on_completion");
    } catch (err) {
      if (!isPermanentDraftFailure(err)) throw err;
      this.logger.warn("Milestone can't be invoiced", { ownerId, milestoneId, code: err.code });
      throw new NonRetryableMessageError(`Milestone ${milestoneId} can't be invoiced: ${err.code}`);
    }
  }

  @OnOutboxMessage(invoiceDrafted.name, { consumer: "invoices.notify-owner-drafted" })
  async onInvoiceDrafted(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { invoiceId } = parseTopicPayload(invoiceDrafted, raw);
    await this.invoiceMail.sendDrafted(invoiceId, traceIdOf(message));
  }

  @OnOutboxMessage(invoiceSent.name, { consumer: "invoices.render-pdf" })
  async onInvoiceSent(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { invoiceId } = parseTopicPayload(invoiceSent, raw);
    await this.invoicingProducer.enqueue(
      "render-invoice-pdf",
      { invoiceId },
      { idempotencyKey: invoiceId, traceId: traceIdOf(message) },
    );
  }
}
