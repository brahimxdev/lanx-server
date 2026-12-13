import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { authMaintenanceQueue, type AuthMaintenanceQueue } from "./auth.queue.js";
import { type AuthPruneCounts, AuthRepository } from "./auth.repository.js";

export const PRUNE_BATCH_SIZE = 500;

/** One job at a time: a scheduled sweep, not latency-bound. */
@Processor(authMaintenanceQueue.name, { concurrency: 1 })
export class AuthMaintenanceProcessor extends QueueProcessor<AuthMaintenanceQueue> {
  protected readonly definition = authMaintenanceQueue;

  protected readonly handlers: JobHandlers<AuthMaintenanceQueue> = {
    "prune-expired": () => this.pruneExpired(),
  };

  constructor(
    private readonly repository: AuthRepository,
    private readonly clock: Clock,
  ) {
    super();
  }

  /** Deletes expired sessions, refresh tokens, OIDC logins and email tokens. Idempotent. */
  async pruneExpired(): Promise<AuthPruneCounts> {
    const deleted = await this.repository.pruneExpired(this.clock.now(), PRUNE_BATCH_SIZE);
    this.logger.log(
      `Pruned expired auth state: ${deleted.sessions} sessions, ${deleted.refreshTokens} refresh tokens, ` +
        `${deleted.oidcLogins} OIDC logins, ${deleted.emailTokens} email tokens`,
    );
    return deleted;
  }
}
