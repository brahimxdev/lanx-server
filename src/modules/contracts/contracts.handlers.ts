import { Injectable, Logger } from "@nestjs/common";
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  type OutboxHandlerContext,
} from "@nestjs/outbox";
import { AppException } from "@/core/errors/index.js";
import { parseTopicPayload, traceIdOf } from "@/core/outbox/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import { ProposalsErrors } from "@/modules/proposals/proposals.errors.js";
import { proposalAccepted } from "@/modules/proposals/proposals.events.js";
import { contractSigned } from "./contracts.events.js";
import { contractsQueue, type ContractsQueue } from "./contracts.queue.js";
import { ContractsService } from "./contracts.service.js";

const isPermanent = (err: unknown): err is AppException =>
  err instanceof AppException &&
  (err.status === 404 || err.code === ProposalsErrors.PROPOSAL_INVALID_STATE.code);

@Injectable()
export class ContractsHandlers {
  private readonly logger = new Logger(ContractsHandlers.name);

  constructor(
    private readonly contractsService: ContractsService,
    @InjectProducer(contractsQueue)
    private readonly contractsProducer: QueueProducer<ContractsQueue>,
  ) {}

  @OnOutboxMessage(contractSigned.name, { consumer: "contracts.render-signed-pdf" })
  async onContractSigned(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { contractId } = parseTopicPayload(contractSigned, raw);
    await this.contractsProducer.enqueue(
      "render-signed-pdf",
      { contractId },
      { idempotencyKey: contractId, traceId: traceIdOf(message) },
    );
  }

  @OnOutboxMessage(proposalAccepted.name, { consumer: "contracts.draft-from-proposal" })
  async onProposalAccepted(raw: unknown): Promise<void> {
    const { proposalId, ownerId } = parseTopicPayload(proposalAccepted, raw);
    try {
      const contract = await this.contractsService.draftFromProposal(ownerId, proposalId);
      this.logger.log("Proposal drafted as contract", {
        ownerId,
        proposalId,
        contractId: contract.id,
      });
    } catch (err) {
      if (!isPermanent(err)) throw err;
      this.logger.warn("Proposal can't be drafted as a contract", {
        ownerId,
        proposalId,
        code: err.code,
      });
      throw new NonRetryableMessageError(
        `Proposal ${proposalId} can't be drafted as a contract: ${err.code}`,
      );
    }
  }
}
