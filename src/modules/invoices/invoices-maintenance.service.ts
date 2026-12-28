import { Injectable, Logger } from "@nestjs/common";
import type { InvoiceTrigger } from "@/core/billing/index.js";
import { failureCode } from "@/core/errors/index.js";
import { Clock, todayIn } from "@/core/time/index.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import type { MilestoneRow } from "@/modules/projects/projects.tables.js";
import { UsersService } from "@/modules/users/users.service.js";
import { isPermanentDraftFailure } from "./domain/auto-invoice.js";
import { InvoicesService } from "./invoices.service.js";

export const DRAFT_GRACE_MS = 15 * 60_000;
export const DRAFT_BATCH_SIZE = 500;

// UTC+14: no timezone reaches a date sooner.
const EARLIEST_TIMEZONE = "Pacific/Kiritimati";

type UnbilledMilestone = Pick<MilestoneRow, "id" | "ownerId" | "dueOn">;

interface DraftRun {
  label: "completed" | "due";
  trigger: InvoiceTrigger;
  listPage: (page: { afterId: string | undefined; limit: number }) => Promise<UnbilledMilestone[]>;
  isReady?: (milestone: UnbilledMilestone) => Promise<boolean>;
}

@Injectable()
export class InvoicesMaintenanceService {
  private readonly logger = new Logger(InvoicesMaintenanceService.name);

  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly projectsService: ProjectsService,
    private readonly usersService: UsersService,
    private readonly clock: Clock,
  ) {}

  async draftCompletedMilestones(signal?: AbortSignal): Promise<number> {
    const completedBefore = new Date(this.clock.now().getTime() - DRAFT_GRACE_MS);
    return this.draftAll(
      {
        label: "completed",
        trigger: "on_completion",
        listPage: (page) =>
          this.projectsService.listCompletedUnbilledForSystem({ ...page, completedBefore }),
      },
      signal,
    );
  }

  async draftDueMilestones(signal?: AbortSignal): Promise<number> {
    const now = this.clock.now();
    const dueOnOrBefore = todayIn(EARLIEST_TIMEZONE, now);
    const timezones = new Map<string, string>();

    return this.draftAll(
      {
        label: "due",
        trigger: "on_due_date",
        listPage: (page) =>
          this.projectsService.listDueUnbilledForSystem({ ...page, dueOnOrBefore }),
        isReady: async ({ ownerId, dueOn }) => {
          const timezone = timezones.get(ownerId) ?? (await this.usersService.getTimezone(ownerId));
          timezones.set(ownerId, timezone);
          return dueOn !== null && dueOn <= todayIn(timezone, now);
        },
      },
      signal,
    );
  }

  private async draftAll(
    { label, trigger, listPage, isReady }: DraftRun,
    signal?: AbortSignal,
  ): Promise<number> {
    let drafted = 0;
    const retryable: unknown[] = [];
    let afterId: string | undefined;

    while (!signal?.aborted) {
      const page = await listPage({ afterId, limit: DRAFT_BATCH_SIZE });
      for (const milestone of page) {
        if (signal?.aborted) break;
        const { id: milestoneId, ownerId } = milestone;
        try {
          if (isReady && !(await isReady(milestone))) continue;
          const invoice = await this.invoicesService.draftForMilestone(
            ownerId,
            milestoneId,
            trigger,
          );
          if (invoice) drafted++;
        } catch (err) {
          const permanent = isPermanentDraftFailure(err);
          if (!permanent) retryable.push(err);
          this.logger.warn(`Invoice not drafted from ${label} milestone`, {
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

    this.logger.log(`Drafted ${drafted} invoices from ${label} milestones`);
    if (retryable.length > 0) {
      throw new AggregateError(
        retryable,
        `${retryable.length} ${label} milestones failed to be invoiced`,
      );
    }
    return drafted;
  }
}
