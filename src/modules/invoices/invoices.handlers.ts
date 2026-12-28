import { Injectable, Logger } from "@nestjs/common";
import { NonRetryableMessageError, OnOutboxMessage } from "@nestjs/outbox";
import { parseTopicPayload } from "@/core/outbox/index.js";
import { milestoneCompleted } from "@/modules/projects/projects.events.js";
import { isPermanentDraftFailure } from "./domain/auto-invoice.js";
import { InvoicesService } from "./invoices.service.js";

@Injectable()
export class InvoicesHandlers {
  private readonly logger = new Logger(InvoicesHandlers.name);

  constructor(private readonly invoicesService: InvoicesService) {}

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
}
