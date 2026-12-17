import { Inject, Injectable, Logger } from "@nestjs/common";
import { appConfig, type AppConfig } from "@/config/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import {
  type EnqueueOptions,
  InjectProducer,
  type JobInput,
  type JobName,
  JobAlreadyFailedError,
  type QueueProducer,
} from "@/core/queues/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import { fromNameFor } from "@/modules/proposals/domain/mail-format.js";
import { UsersService } from "@/modules/users/users.service.js";
import { ContractsRepository } from "./contracts.repository.js";
import type { ContractRow } from "./contracts.tables.js";

// The job data holds a working link (TRD §7).
const LINK_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

export const signedPdfFileName = (number: string): string => `${number}-signed.pdf`;

export class ContractLinkUnrevealableError extends Error {
  constructor(contractId: string) {
    super(`Public link for contract ${contractId} can't be revealed`);
    this.name = "ContractLinkUnrevealableError";
  }
}

@Injectable()
export class ContractMailService {
  private readonly logger = new Logger(ContractMailService.name);

  constructor(
    private readonly contractsRepository: ContractsRepository,
    private readonly usersService: UsersService,
    private readonly publicLinks: PublicLinksService,
    @Inject(appConfig.KEY) private readonly app: AppConfig,
    @InjectProducer(mailQueue) private readonly mail: QueueProducer<MailQueue>,
  ) {}

  async sendToClient(contractId: string, revision: number, traceId?: string): Promise<void> {
    const contract = await this.contractsRepository.findByIdForSystem(contractId);
    if (
      !contract ||
      contract.status !== "sent" ||
      contract.revision !== revision ||
      !contract.clientSnapshot ||
      !contract.senderSnapshot
    ) {
      this.logger.log("Contract no longer awaiting this revision's signature, email skipped", {
        contractId,
        revision,
      });
      return;
    }

    const url = this.publicUrlOf(contract);
    if (url === null) throw new ContractLinkUnrevealableError(contractId);

    const signatures = await this.contractsRepository.findSignatures(contractId, revision);
    const owner = signatures.find(({ party }) => party === "owner");
    if (!owner) throw new Error(`Sent contract ${contractId} has no owner signature`);

    const { businessName, email: ownerEmail } = contract.senderSnapshot;
    await this.enqueue(
      "send-contract",
      {
        to: contract.clientSnapshot.email,
        fromName: fromNameFor(businessName),
        replyTo: ownerEmail,
        businessName,
        ownerName: owner.signerName,
        number: contract.number,
        title: contract.title,
        totalAmount: contract.totalAmount,
        currency: contract.currency as CurrencyCode,
        url,
      },
      {
        idempotencyKey: `${contractId}-r${revision}`,
        ...(traceId === undefined ? {} : { traceId }),
        ...LINK_JOB,
      },
    );
  }

  async sendSigned(contract: ContractRow, signedPdfFileId: string): Promise<void> {
    const { id, ownerId, clientSnapshot, senderSnapshot } = contract;
    if (!clientSnapshot || !senderSnapshot) {
      throw new Error(`Signed contract ${id} is missing its snapshots`);
    }
    const signatures = await this.contractsRepository.findSignatures(id, contract.revision);
    const client = signatures.find(({ party }) => party === "client");
    if (!client) throw new Error(`Signed contract ${id} has no client signature`);

    const owner = await this.usersService.getById(ownerId);
    const common = {
      number: contract.number,
      title: contract.title,
      clientName: clientSnapshot.displayName,
      signedByName: client.signerName,
      signedAt: client.signedAt.toISOString(),
      timezone: owner.timezone,
      attachments: [{ fileId: signedPdfFileId, fileName: signedPdfFileName(contract.number) }],
    };

    await this.enqueue(
      "send-contract-signed",
      {
        ...common,
        to: owner.email,
        recipient: "owner",
        url: `${new URL(this.app.frontEndDomain).origin}/contracts/${id}`,
      },
      { idempotencyKey: `${id}-owner` },
    );

    const url = this.publicUrlOf(contract);
    if (url === null) return;
    await this.enqueue(
      "send-contract-signed",
      {
        ...common,
        to: clientSnapshot.email,
        recipient: "client",
        fromName: fromNameFor(senderSnapshot.businessName),
        replyTo: senderSnapshot.email,
        url,
      },
      { idempotencyKey: `${id}-client`, ...LINK_JOB },
    );
  }

  private publicUrlOf(contract: ContractRow): string | null {
    if (contract.publicTokenCiphertext === null) return null;
    const token = this.publicLinks.reveal(contract.publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed", { contractId: contract.id });
      return null;
    }
    return this.publicLinks.urlFor("contracts", token);
  }

  private async enqueue<N extends JobName<MailQueue>>(
    name: N,
    data: JobInput<MailQueue, N>,
    options: EnqueueOptions,
  ): Promise<void> {
    try {
      await this.mail.enqueue(name, data, options);
    } catch (err) {
      if (!(err instanceof JobAlreadyFailedError)) throw err;
      this.logger.warn("Mail job failed before; not sending again", {
        job: name,
        key: options.idempotencyKey,
      });
    }
  }
}
