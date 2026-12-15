import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  NonRetryableMessageError,
  OnOutboxMessage,
  type OutboxHandlerContext,
} from "@nestjs/outbox";
import { appConfig, type AppConfig } from "@/config/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { formatMoney } from "@/core/money/index.js";
import { parseTopicPayload, traceIdOf } from "@/core/outbox/index.js";
import { PublicLinksService } from "@/core/public-links/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import {
  type EnqueueOptions,
  InjectProducer,
  type JobInput,
  type JobName,
  JobAlreadyFailedError,
  type QueueProducer,
} from "@/core/queues/index.js";
import { UsersService } from "@/modules/users/users.service.js";
import { formatDateOn, formatInstantIn, fromNameFor } from "./domain/mail-format.js";
import { proposalAccepted, proposalDeclined, proposalSent } from "./proposals.events.js";
import { ProposalsRepository } from "./proposals.repository.js";

// The job data holds a working link (TRD §7).
const LINK_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

@Injectable()
export class ProposalsHandlers {
  private readonly logger = new Logger(ProposalsHandlers.name);

  constructor(
    private readonly repository: ProposalsRepository,
    private readonly usersService: UsersService,
    private readonly publicLinks: PublicLinksService,
    @Inject(appConfig.KEY) private readonly app: AppConfig,
    @InjectProducer(mailQueue) private readonly mail: QueueProducer<MailQueue>,
  ) {}

  @OnOutboxMessage(proposalSent.name, { consumer: "proposals.send-client-email" })
  async onProposalSent(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { proposalId, revision } = parseTopicPayload(proposalSent, raw);
    const proposal = await this.repository.findByIdForSystem(proposalId);
    if (
      !proposal ||
      proposal.status !== "sent" ||
      proposal.revision !== revision ||
      !proposal.clientSnapshot ||
      !proposal.senderSnapshot ||
      !proposal.publicTokenCiphertext
    ) {
      return;
    }

    const token = this.publicLinks.reveal(proposal.publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed", { proposalId });
      throw new NonRetryableMessageError(
        `Public link for proposal ${proposalId} can't be revealed`,
      );
    }

    const { businessName, email: ownerEmail } = proposal.senderSnapshot;
    await this.enqueue(
      "send-proposal",
      {
        to: proposal.clientSnapshot.email,
        fromName: fromNameFor(businessName),
        replyTo: ownerEmail,
        businessName,
        title: proposal.title,
        number: proposal.number,
        total: formatMoney(proposal.total, proposal.currency as CurrencyCode),
        validUntil: proposal.validUntilOn ? formatDateOn(proposal.validUntilOn) : null,
        url: this.publicLinks.urlFor("proposals", token),
      },
      { idempotencyKey: `${proposalId}-r${revision}`, traceId: traceIdOf(message), ...LINK_JOB },
    );
  }

  @OnOutboxMessage(proposalAccepted.name, { consumer: "proposals.notify-owner-accepted" })
  async onProposalAccepted(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { proposalId, ownerId } = parseTopicPayload(proposalAccepted, raw);
    const proposal = await this.repository.findByIdForSystem(proposalId);
    if (
      !proposal ||
      proposal.status !== "accepted" ||
      !proposal.acceptedAt ||
      !proposal.acceptedByName ||
      !proposal.clientSnapshot
    ) {
      return;
    }

    const owner = await this.usersService.getById(ownerId);
    await this.enqueue(
      "send-proposal-accepted",
      {
        to: owner.email,
        clientName: proposal.clientSnapshot.displayName,
        title: proposal.title,
        number: proposal.number,
        acceptedByName: proposal.acceptedByName,
        acceptedAt: formatInstantIn(proposal.acceptedAt, owner.timezone),
        total: formatMoney(proposal.total, proposal.currency as CurrencyCode),
        url: this.ownerUrl(proposalId),
      },
      { idempotencyKey: proposalId, traceId: traceIdOf(message) },
    );
  }

  @OnOutboxMessage(proposalDeclined.name, { consumer: "proposals.notify-owner-declined" })
  async onProposalDeclined(raw: unknown, { message }: OutboxHandlerContext): Promise<void> {
    const { proposalId, ownerId, revision } = parseTopicPayload(proposalDeclined, raw);
    const proposal = await this.repository.findByIdForSystem(proposalId);
    // Revised since: the reason was cleared and the owner has moved on.
    if (
      !proposal ||
      proposal.status !== "declined" ||
      proposal.revision !== revision ||
      !proposal.clientSnapshot
    ) {
      return;
    }

    const owner = await this.usersService.getById(ownerId);
    await this.enqueue(
      "send-proposal-declined",
      {
        to: owner.email,
        clientName: proposal.clientSnapshot.displayName,
        title: proposal.title,
        number: proposal.number,
        reason: proposal.declineReason,
        url: this.ownerUrl(proposalId),
      },
      { idempotencyKey: `${proposalId}-r${revision}`, traceId: traceIdOf(message) },
    );
  }

  private ownerUrl(proposalId: string): string {
    return `${new URL(this.app.frontEndDomain).origin}/proposals/${proposalId}`;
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
