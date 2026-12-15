import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database } from "@/core/database/database.types.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { Clock } from "@/core/time/index.js";
import { proposalExpired } from "./proposals.events.js";
import { ProposalsRepository } from "./proposals.repository.js";

export const EXPIRE_BATCH_SIZE = 500;

@Injectable()
export class ProposalsMaintenanceService {
  private readonly logger = new Logger(ProposalsMaintenanceService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly proposalsRepository: ProposalsRepository,
    private readonly activityRecorder: ActivityRecorder,
    private readonly events: DomainEvents,
    private readonly clock: Clock,
  ) {}

  async expireSent(signal?: AbortSignal): Promise<number> {
    const now = this.clock.now();
    let expired = 0;

    while (!signal?.aborted) {
      const size = await this.db.transaction(async (tx) => {
        const batch = await this.proposalsRepository.expireDue(tx, now, EXPIRE_BATCH_SIZE);
        for (const { id, ownerId, revision } of batch) {
          await this.activityRecorder.record(tx, {
            ownerId,
            subjectType: "proposal",
            subjectId: id,
            action: "proposal.expired",
            actor: "system",
            data: { revision },
          });
          await this.events.add(tx, proposalExpired, {
            key: id,
            payload: { proposalId: id, ownerId, revision },
          });
        }
        return batch.length;
      });
      expired += size;
      if (size < EXPIRE_BATCH_SIZE) break;
    }
    if (signal?.aborted) {
      this.logger.warn("Proposal expiry stopped at its time limit; the next run continues");
    }

    this.logger.log(`Expired ${expired} sent proposals`);
    return expired;
  }
}
