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
import { isWellFormedToken, PublicLinksService } from "@/core/public-links/index.js";
import { Clock } from "@/core/time/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { FilesService, type SignedDownload } from "@/modules/files/files.service.js";
import { toClientSnapshot } from "@/modules/proposals/proposals.mapper.js";
import { ProposalsService } from "@/modules/proposals/proposals.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { ContractsErrors } from "./contracts.errors.js";
import {
  contractSent,
  contractSigned,
} from "./contracts.events.js";
import {
  type ContractDetail,
  type ContractListRow,
  fromAccepted,
  type SignedContract,
  toContractDraftPatch,
  toContractSenderSnapshot,
  toScheduleColumns,
  toSignedContract,
} from "./contracts.mapper.js";
import { ContractsRepository, type ListSignedOptions } from "./contracts.repository.js";
import type {
  ActivityQuery,
  CreateContractRequest,
  ListContractsQuery,
  ScheduleInput,
  SendContractRequest,
  SignContractRequest,
  UpdateContractRequest,
  VoidContractRequest,
} from "./contracts.schemas.js";
import type { ContractRow, ContractSignatureRow } from "./contracts.tables.js";
import { CONSENT_VERSION } from "./domain/consent.js";
import { contentHashOf } from "./domain/content-hash.js";
import { problemsOf } from "./domain/contract-sendability.js";
import { allowedFrom, assertTransition } from "./domain/contract-status.js";
import { isContractLinkActive } from "./domain/public-link.js";

export interface SignatureEvidence {
  ip: string | null;
  userAgent: string | null;
}

export interface PublicContract {
  contract: ContractRow;
  signatures: ContractSignatureRow[];
}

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
    private readonly usersService: UsersService,
    private readonly documentNumbers: DocumentNumbers,
    private readonly activityRecorder: ActivityRecorder,
    private readonly events: DomainEvents,
    private readonly publicLinks: PublicLinksService,
    private readonly clock: Clock,
    private readonly filesService: FilesService,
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
    return { contract, signatures: [], publicUrl: null };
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

  async send(
    ownerId: string,
    id: string,
    body: SendContractRequest,
    evidence: SignatureEvidence,
  ): Promise<ContractDetail> {
    const detail = await this.db.transaction(async (tx) => {
      const current = await this.contractsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw contractNotFound();
      assertTransition(current.status, "send");

      const problems = problemsOf({
        scope: current.scope,
        billingType: current.billingType,
        totalAmount: current.totalAmount,
        milestones: current.milestoneSchedule,
      });
      if (problems.length > 0) {
        throw new AppException(ContractsErrors.CONTRACT_NOT_SENDABLE, {
          extensions: { problems },
        });
      }

      const client = await this.clientsService.requireActiveForOwner(ownerId, current.clientId, tx);
      const clientSnapshot = toClientSnapshot(client);
      const senderSnapshot = toContractSenderSnapshot(
        await this.usersService.getSenderProfile(ownerId),
      );
      const revision = current.revision + 1;
      const contentHash = contentHashOf({
        number: current.number,
        revision,
        title: current.title,
        scope: current.scope,
        terms: current.terms,
        currency: current.currency,
        billingType: current.billingType,
        totalAmount: current.totalAmount,
        taxRateBps: current.taxRateBps,
        milestones: current.milestoneSchedule,
        client: clientSnapshot,
        sender: senderSnapshot,
        consentVersion: CONSENT_VERSION,
      });
      const link = this.publicLinks.issue();
      const now = this.clock.now();

      const contract = await this.contractsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("send"),
        {
          status: "sent",
          revision,
          clientSnapshot,
          senderSnapshot,
          contentHash,
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
          publicTokenRevokedAt: null,
          sentAt: now,
          viewedAt: null,
        },
      );
      if (!contract) throw contractNotFound();
      await this.contractsRepository.insertSignature(tx, {
        ownerId,
        contractId: id,
        revision,
        party: "owner",
        signerName: body.name,
        signerEmail: senderSnapshot.email,
        signedAt: now,
        ip: evidence.ip,
        userAgent: evidence.userAgent,
        consentVersion: CONSENT_VERSION,
        contentHash,
      });
      await this.record(tx, contract, "contract.sent");
      await this.events.add(tx, contractSent, {
        key: id,
        payload: { contractId: id, ownerId, revision },
      });
      return this.withSignatures(contract, tx);
    });
    this.logger.log("Contract sent", {
      ownerId,
      contractId: id,
      revision: detail.contract.revision,
    });
    return detail;
  }

  async revise(ownerId: string, id: string): Promise<ContractDetail> {
    const { detail, revised } = await this.db.transaction(async (tx) => {
      const current = await this.contractsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw contractNotFound();
      if (current.status === "draft") {
        return { detail: await this.withSignatures(current, tx), revised: false };
      }
      assertTransition(current.status, "revise");

      // The hash stays so the old link answers 410 rather than 404.
      const contract = await this.contractsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("revise"),
        {
          status: "draft",
          publicTokenRevokedAt: this.clock.now(),
          contentHash: null,
          viewedAt: null,
        },
      );
      if (!contract) throw contractNotFound();
      await this.record(tx, contract, "contract.revised");
      return { detail: await this.withSignatures(contract, tx), revised: true };
    });
    if (revised) {
      this.logger.log("Contract revised", {
        ownerId,
        contractId: id,
        revision: detail.contract.revision,
      });
    }
    return detail;
  }

  async voidContract(
    ownerId: string,
    id: string,
    body: VoidContractRequest,
  ): Promise<ContractDetail> {
    const { detail, voided } = await this.db.transaction(async (tx) => {
      const current = await this.contractsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw contractNotFound();
      if (current.status === "void") {
        return { detail: await this.withSignatures(current, tx), voided: false };
      }
      assertTransition(current.status, "void");

      const now = this.clock.now();
      const contract = await this.contractsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("void"),
        {
          status: "void",
          voidedAt: now,
          voidReason: body.reason || null,
          ...(current.publicTokenHash !== null && { publicTokenRevokedAt: now }),
        },
      );
      if (!contract) throw contractNotFound();
      await this.record(tx, contract, "contract.voided");
      return { detail: await this.withSignatures(contract, tx), voided: true };
    });
    if (voided) {
      this.logger.log("Contract voided", {
        ownerId,
        contractId: id,
        revision: detail.contract.revision,
      });
    }
    return detail;
  }

  async viewPublic(token: string): Promise<PublicContract> {
    const found = await this.contractsRepository.findByTokenHash(this.hashOf(token));
    if (!found) throw contractNotFound();
    if (!isContractLinkActive(found)) throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);

    let contract = found;
    if (found.status === "sent" && found.viewedAt === null) {
      contract = await this.db.transaction(async (tx) => {
        const viewed = await this.contractsRepository.markViewed(tx, found.id, this.clock.now());
        if (!viewed) return found;
        await this.record(tx, viewed, "contract.viewed", "client");
        return viewed;
      });
    }
    return this.withPublicSignatures(contract);
  }

  async signPublic(
    token: string,
    body: SignContractRequest,
    evidence: SignatureEvidence,
  ): Promise<PublicContract> {
    const hash = this.hashOf(token);
    const now = this.clock.now();
    const { result, signed } = await this.db.transaction(async (tx) => {
      const updated = await this.contractsRepository.transitionByTokenHash(
        tx,
        hash,
        allowedFrom("sign"),
        { contentHash: body.contentHash },
        { status: "signed", signedAt: now },
      );
      if (updated) {
        const { id, ownerId, revision, clientSnapshot } = updated;
        if (!clientSnapshot) throw new Error(`Contract ${id} has no client snapshot`);
        await this.contractsRepository.insertSignature(tx, {
          ownerId,
          contractId: id,
          revision,
          party: "client",
          signerName: body.name,
          signerEmail: clientSnapshot.email,
          signedAt: now,
          ip: evidence.ip,
          userAgent: evidence.userAgent,
          consentVersion: CONSENT_VERSION,
          contentHash: body.contentHash,
        });
        await this.record(tx, updated, "contract.signed", "client");
        await this.events.add(tx, contractSigned, {
          key: id,
          payload: { contractId: id, ownerId, revision },
        });
        return { result: await this.withPublicSignatures(updated, tx), signed: true };
      }

      const current = await this.contractsRepository.findByTokenHash(hash, tx);
      if (!current) throw contractNotFound();
      if (current.status === "signed") {
        return { result: await this.withPublicSignatures(current, tx), signed: false };
      }
      if (!isContractLinkActive(current)) {
        throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);
      }
      throw new AppException(ContractsErrors.CONTRACT_CONTENT_CHANGED);
    });
    if (signed) {
      this.logger.log("Contract signed", {
        ownerId: result.contract.ownerId,
        contractId: result.contract.id,
        revision: result.contract.revision,
      });
    }
    return result;
  }

  async createPublicDownloadUrl(token: string): Promise<SignedDownload> {
    const contract = await this.contractsRepository.findByTokenHash(this.hashOf(token));
    if (!contract) throw contractNotFound();
    if (!isContractLinkActive(contract))
      throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);
    if (contract.status !== "signed" || contract.signedPdfFileId === null) {
      throw new AppException(ContractsErrors.CONTRACT_PDF_NOT_READY);
    }
    return this.filesService.createDownloadUrl(contract.ownerId, contract.signedPdfFileId, {
      disposition: "attachment",
    });
  }

  async getSignedSnapshot(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<SignedContract> {
    const contract = await this.contractsRepository.findByIdForOwner(ownerId, id, tx);
    if (!contract) throw contractNotFound();
    if (contract.status !== "signed") {
      throw new AppException(ContractsErrors.CONTRACT_INVALID_STATE, {
        detail: "The contract hasn't been signed.",
      });
    }
    return toSignedContract(contract);
  }

  // system
  async listSignedForSystem(
    options: ListSignedOptions,
  ): Promise<Pick<ContractRow, "id" | "ownerId">[]> {
    return this.contractsRepository.listSigned(options);
  }

  private hashOf(token: string): string {
    if (!isWellFormedToken(token)) throw contractNotFound();
    return this.publicLinks.hashToken(token);
  }

  private async withPublicSignatures(
    contract: ContractRow,
    tx: DbExecutor = this.db,
  ): Promise<PublicContract> {
    const signatures = await this.contractsRepository.findSignatures(
      contract.id,
      contract.revision,
      tx,
    );
    return { contract, signatures };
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
    return { contract, signatures, publicUrl: this.publicUrlOf(contract) };
  }

  private publicUrlOf(contract: ContractRow): string | null {
    if (!isContractLinkActive(contract) || contract.publicTokenCiphertext === null) return null;
    const token = this.publicLinks.reveal(contract.publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed", { contractId: contract.id });
      return null;
    }
    return this.publicLinks.urlFor("contracts", token);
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
