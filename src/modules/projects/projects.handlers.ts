import { Injectable, Logger } from "@nestjs/common";
import { NonRetryableMessageError, OnOutboxMessage } from "@nestjs/outbox";
import { parseTopicPayload } from "@/core/outbox/index.js";
import { contractSigned } from "@/modules/contracts/contracts.events.js";
import { isPermanentContractFailure } from "./domain/contract-failure.js";
import { ProjectsService } from "./projects.service.js";

@Injectable()
export class ProjectsHandlers {
  private readonly logger = new Logger(ProjectsHandlers.name);

  constructor(private readonly projectsService: ProjectsService) {}

  @OnOutboxMessage(contractSigned.name, { consumer: "projects.create-from-contract" })
  async onContractSigned(raw: unknown): Promise<void> {
    const { contractId, ownerId } = parseTopicPayload(contractSigned, raw);
    try {
      const project = await this.projectsService.createFromContract(ownerId, contractId);
      this.logger.log("Project created from contract", {
        ownerId,
        contractId,
        projectId: project.id,
      });
    } catch (err) {
      if (!isPermanentContractFailure(err)) throw err;
      this.logger.warn("Contract can't become a project", { ownerId, contractId, code: err.code });
      throw new NonRetryableMessageError(
        `Contract ${contractId} can't become a project: ${err.code}`,
      );
    }
  }
}
