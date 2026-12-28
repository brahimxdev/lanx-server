import { Injectable, Logger } from "@nestjs/common";
import { failureCode } from "@/core/errors/index.js";
import { Clock } from "@/core/time/index.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import { isPermanentDraftFailure } from "./domain/auto-invoice.js";
import { InvoicesService } from "./invoices.service.js";

export const DRAFT_GRACE_MS = 15 * 60_000;
export const DRAFT_BATCH_SIZE = 500;

@Injectable()
export class InvoicesMaintenanceService {
  private readonly logger = new Logger(InvoicesMaintenanceService.name);

  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly projectsService: ProjectsService,
    private readonly clock: Clock,
  ) {}

  async draftCompletedMilestones(signal?: AbortSignal): Promise<number> {
    const completedBefore = new Date(this.clock.now().getTime() - DRAFT_GRACE_MS);
    let drafted = 0;
    const retryable: unknown[] = [];
    let afterId: string | undefined;

    while (!signal?.aborted) {
      const page = await this.projectsService.listCompletedUnbilledForSystem({
        completedBefore,
        afterId,
        limit: DRAFT_BATCH_SIZE,
      });
      for (const { id: milestoneId, ownerId } of page) {
        if (signal?.aborted) break;
        try {
          const invoice = await this.invoicesService.draftForMilestone(
            ownerId,
            milestoneId,
            "on_completion",
          );
          if (invoice) drafted++;
        } catch (err) {
          const permanent = isPermanentDraftFailure(err);
          if (!permanent) retryable.push(err);
          this.logger.warn("Invoice not drafted from completed milestone", {
            ownerId,
            milestoneId,
            permanent,
            code: failureCode(err),
          });
        }
      }
      if (page.length < DRAFT_BATCH_SIZE) break;
      afterId = page.at(-1)?.id;
    }
    if (signal?.aborted) {
      this.logger.warn("Milestone invoicing stopped at its time limit; the next run continues");
    }

    this.logger.log(`Drafted ${drafted} invoices from completed milestones`);
    if (retryable.length > 0) {
      throw new AggregateError(
        retryable,
        `${retryable.length} completed milestones failed to be invoiced`,
      );
    }
    return drafted;
  }
}
