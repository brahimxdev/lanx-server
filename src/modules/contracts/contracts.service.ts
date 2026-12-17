import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import {
  type ActivityActor,
  type ActivityEventRow,
  ActivityRecorder,
} from "@/core/activity/index.js";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  decodeCursor,
  encodeCursor,
  type FieldError,
  type Page,
  toPage,
} from "@/core/http/index.js";
import { DocumentNumbers } from "@/core/numbering/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { ProposalsService } from "@/modules/proposals/proposals.service.js";
import { ContractsErrors } from "./contracts.errors.js";
import { contractDrafted } from "./contracts.events.js";
import {
  type ContractDetail,
  type ContractListRow,
  fromAccepted,
  toContractDraftPatch,
  toScheduleColumns,
} from "./contracts.mapper.js";
import { ContractsRepository } from "./contracts.repository.js";
import type {
  ActivityQuery,
  CreateContractRequest,
  ListContractsQuery,
  ScheduleInput,
  UpdateContractRequest,
} from "./contracts.schemas.js";
import type { ContractRow } from "./contracts.tables.js";
import { assertTransition } from "./domain/contract-status.js";

const contractNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Contract not found." });

const validationFailed = (errors: FieldError[]) =>
  new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });

const assertDueDates = (schedule: ScheduleInput): void => {
  const errors: FieldError[] = schedule.milestones.flatMap((milestone, i) =>
    milestone.invoiceTrigger === "on_due_date" && !milestone.dueOn
      ? [
          {
            path: `schedule.milestones.${i}.dueOn`,
            message: "Required when invoiceTrigger is on_due_date",
          },
        ]
      : [],
  );
  if (errors.length > 0) throw validationFailed(errors);
};

@Injectable()
export class ContractsService {
  private readonly logger = new Logger(ContractsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly contractsRepository: ContractsRepository,
    private readonly clientsService: ClientsService,
    private readonly proposalsService: ProposalsService,
    private readonly documentNumbers: DocumentNumbers,
    private readonly activityRecorder: ActivityRecorder,
    private readonly events: DomainEvents,
  ) {}

  async draftFromProposal(ownerId: string, proposalId: string): Promise<ContractRow> {
    const existing = await this.contractsRepository.findByProposalIdForOwner(ownerId, proposalId);
    if (existing) return existing;
    try {
      return await this.db.transaction(async (tx) => {
        const proposal = await this.proposalsService.getAcceptedSnapshot(ownerId, proposalId, tx);
        const number = await this.documentNumbers.next(tx, ownerId, "contract");
        const created = await this.contractsRepository.insert(tx, fromAccepted(proposal, number));
        await this.record(tx, created, "contract.drafted", "system");
        await this.events.add(tx, contractDrafted, {
          key: created.id,
          payload: { contractId: created.id, ownerId, revision: created.revision },
        });
        return created;
      });
    } catch (err) {
      if (!isUniqueViolation(err, "contracts_proposal_id_key")) throw err;
      const winner = await this.contractsRepository.findByProposalIdForOwner(ownerId, proposalId);
      if (!winner) throw err;
      return winner;
    }
  }

  async create(ownerId: string, body: CreateContractRequest): Promise<ContractDetail> {
    const contract = await this.db.transaction(async (tx) => {
      await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      assertDueDates(body.schedule);
      const number = await this.documentNumbers.next(tx, ownerId, "contract");
      const created = await this.contractsRepository.insert(tx, {
        ownerId,
        number,
        proposalId: null,
        clientId: body.clientId,
        title: body.title,
        scope: body.scope || null,
        terms: body.terms || null,
        currency: body.currency,
        taxRateBps: body.taxRateBps,
        ...toScheduleColumns(body.schedule),
      });
      await this.record(tx, created, "contract.created");
      return created;
    });
    this.logger.log("Contract created", { contractId: contract.id, ownerId });
    return { contract, signatures: [] };
  }

  async get(ownerId: string, id: string): Promise<ContractDetail> {
    const contract = await this.contractsRepository.findByIdForOwner(ownerId, id);
    if (!contract) throw contractNotFound();
    return this.withSignatures(contract);
  }

  async list(ownerId: string, query: ListContractsQuery): Promise<Page<ContractListRow>> {
    const { sort, limit, cursor } = query;
    const after = cursor === undefined ? undefined : decodeCursor(cursor, sort, null);
    const rows = await this.contractsRepository.listForOwner(ownerId, {
      status: query.status,
      clientId: query.clientId,
      proposalId: query.proposalId,
      q: query.q,
      sort,
      limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    const page = toPage(rows, limit, (last) => encodeCursor(sort, { id: last.id }));

    const names = await this.clientsService.getDisplayNamesForOwner(
      ownerId,
      page.data.map((row) => row.clientId),
    );
    return {
      data: page.data.map((row) => ({ ...row, clientName: names.get(row.clientId) ?? "" })),
      nextCursor: page.nextCursor,
    };
  }

  async activity(
    ownerId: string,
    id: string,
    query: ActivityQuery,
  ): Promise<Page<ActivityEventRow>> {
    const contract = await this.contractsRepository.findByIdForOwner(ownerId, id);
    if (!contract) throw contractNotFound();
    return this.activityRecorder.listForSubjectForOwner(ownerId, "contract", id, query);
  }

  async update(ownerId: string, id: string, body: UpdateContractRequest): Promise<ContractDetail> {
    return this.db.transaction(async (tx) => {
      const current = await this.contractsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw contractNotFound();
      assertTransition(current.status, "edit");

      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        if (current.proposalId !== null) {
          throw validationFailed([
            {
              path: "clientId",
              message: "A contract drafted from a proposal keeps the proposal's client",
            },
          ]);
        }
        await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      }
      if (body.schedule) assertDueDates(body.schedule);

      const contract = await this.contractsRepository.updateDraftForOwner(
        tx,
        ownerId,
        id,
        toContractDraftPatch(body),
      );
      if (!contract) throw contractNotFound();
      await this.record(tx, contract, "contract.updated");
      return this.withSignatures(contract, tx);
    });
  }

  async delete(ownerId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await this.contractsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw contractNotFound();
      assertTransition(current.status, "delete");
      if (current.revision > 0) {
        throw new AppException(ContractsErrors.CONTRACT_INVALID_STATE, {
          detail: "A contract that was sent before can't be deleted. Void it instead.",
        });
      }
      if (current.proposalId !== null) {
        throw new AppException(ContractsErrors.CONTRACT_INVALID_STATE, {
          detail: "A contract drafted from a proposal can't be deleted. Void it instead.",
        });
      }
      await this.activityRecorder.deleteForSubjectForOwner(tx, ownerId, "contract", id);
      await this.contractsRepository.deleteDraftForOwner(tx, ownerId, id);
    });
    this.logger.log("Contract deleted", { contractId: id, ownerId });
  }

  private async withSignatures(
    contract: ContractRow,
    tx: DbExecutor = this.db,
  ): Promise<ContractDetail> {
    const signatures =
      contract.revision === 0
        ? []
        : await this.contractsRepository.findSignaturesForOwner(
            contract.ownerId,
            contract.id,
            contract.revision,
            tx,
          );
    return { contract, signatures };
  }

  private async record(
    tx: DbExecutor,
    contract: ContractRow,
    action: string,
    actor: ActivityActor = "owner",
  ): Promise<void> {
    await this.activityRecorder.record(tx, {
      ownerId: contract.ownerId,
      subjectType: "contract",
      subjectId: contract.id,
      action,
      actor,
      data: { revision: contract.revision },
    });
  }
}
