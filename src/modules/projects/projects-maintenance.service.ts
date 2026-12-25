import { Injectable, Logger } from "@nestjs/common";
import { getPgError } from "@/core/database/errors/pg-errors.js";
import { AppException } from "@/core/errors/index.js";
import { Clock } from "@/core/time/index.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { isPermanentContractFailure } from "./domain/contract-failure.js";
import { ProjectsRepository } from "./projects.repository.js";
import { ProjectsService } from "./projects.service.js";

export const RECONCILE_GRACE_MS = 15 * 60_000;
export const RECONCILE_BATCH_SIZE = 500;

// Not err.message: a Drizzle error's message holds the query parameters, titles included.
const failureCode = (err: unknown): string => {
  if (err instanceof AppException) return err.code;
  return getPgError(err)?.code ?? (err instanceof Error ? err.name : "unknown");
};

@Injectable()
export class ProjectsMaintenanceService {
  private readonly logger = new Logger(ProjectsMaintenanceService.name);

  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly projectsService: ProjectsService,
    private readonly contractsService: ContractsService,
    private readonly clock: Clock,
  ) {}

  async reconcileContracts(signal?: AbortSignal): Promise<number> {
    const signedBefore = new Date(this.clock.now().getTime() - RECONCILE_GRACE_MS);
    let created = 0;
    const retryable: unknown[] = [];
    let afterId: string | undefined;

    while (!signal?.aborted) {
      const page = await this.contractsService.listSignedForSystem({
        signedBefore,
        afterId,
        limit: RECONCILE_BATCH_SIZE,
      });
      const withProject = new Set(
        await this.projectsRepository.findContractIdsWithProject(page.map(({ id }) => id)),
      );
      for (const { id: contractId, ownerId } of page) {
        if (signal?.aborted) break;
        if (withProject.has(contractId)) continue;
        try {
          await this.projectsService.createFromContract(ownerId, contractId);
          created++;
        } catch (err) {
          const permanent = isPermanentContractFailure(err);
          if (!permanent) retryable.push(err);
          this.logger.warn("Project not created from signed contract", {
            ownerId,
            contractId,
            permanent,
            code: failureCode(err),
          });
        }
      }
      if (page.length < RECONCILE_BATCH_SIZE) break;
      afterId = page.at(-1)?.id;
    }
    if (signal?.aborted) {
      this.logger.warn("Contract reconcile stopped at its time limit; the next run continues");
    }

    this.logger.log(`Created ${created} projects from signed contracts`);
    if (retryable.length > 0) {
      throw new AggregateError(
        retryable,
        `${retryable.length} signed contracts failed to become projects`,
      );
    }
    return created;
  }
}
