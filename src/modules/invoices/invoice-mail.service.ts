import { Inject, Injectable, Logger } from "@nestjs/common";
import { appConfig, type AppConfig } from "@/config/index.js";
import { fromNameFor, mailQueue, type MailQueue } from "@/core/mail/index.js";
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
import { ClientsService } from "@/modules/clients/clients.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { InvoicesRepository } from "./invoices.repository.js";

// The job data holds a working link (TRD §8).
const LINK_JOB = { removeOnComplete: true, removeOnFail: { age: 60 * 60 } } as const;

export const invoicePdfFileName = (number: string): string => `${number}.pdf`;

@Injectable()
export class InvoiceMailService {
  private readonly logger = new Logger(InvoiceMailService.name);

  constructor(
    private readonly invoicesRepository: InvoicesRepository,
    private readonly clientsService: ClientsService,
    private readonly usersService: UsersService,
    private readonly publicLinks: PublicLinksService,
    @Inject(appConfig.KEY) private readonly app: AppConfig,
    @InjectProducer(mailQueue) private readonly mail: QueueProducer<MailQueue>,
  ) {}

  async sendDrafted(invoiceId: string, traceId?: string): Promise<void> {
    const invoice = await this.invoicesRepository.findByIdForSystem(invoiceId);
    if (invoice?.status !== "draft") {
      this.logger.log("Invoice no longer a draft, email skipped", { invoiceId });
      return;
    }

    const { ownerId, clientId } = invoice;
    const lines = await this.invoicesRepository.findLinesForOwner(ownerId, invoiceId);
    const milestoneLine = lines.find(({ kind }) => kind === "milestone");
    if (!milestoneLine) throw new Error(`Drafted invoice ${invoiceId} has no milestone line`);
    const clientName = (await this.clientsService.getDisplayNamesForOwner(ownerId, [clientId])).get(
      clientId,
    );
    if (!clientName) throw new Error(`Drafted invoice ${invoiceId} has no client`);
    const owner = await this.usersService.getById(ownerId);

    await this.enqueue(
      "send-invoice-drafted",
      {
        to: owner.email,
        number: invoice.number,
        milestoneTitle: milestoneLine.description,
        clientName,
        total: invoice.total,
        currency: invoice.currency as CurrencyCode,
        url: `${new URL(this.app.frontEndDomain).origin}/invoices/${invoiceId}`,
      },
      { idempotencyKey: invoiceId, ...(traceId === undefined ? {} : { traceId }) },
    );
  }

  async sendToClient(invoiceId: string): Promise<void> {
    const invoice = await this.invoicesRepository.findByIdForSystem(invoiceId);
    if (invoice?.status !== "open" || invoice.pdfFileId === null) {
      this.logger.log("Invoice not open with a PDF, client email skipped", { invoiceId });
      return;
    }

    const { clientSnapshot, senderSnapshot, publicTokenCiphertext, dueOn } = invoice;
    if (!clientSnapshot || !senderSnapshot || !publicTokenCiphertext || !dueOn) {
      throw new Error(`Sent invoice ${invoiceId} is missing its snapshots, link or due date`);
    }
    const token = this.publicLinks.reveal(publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed, client email not sent", { invoiceId });
      return;
    }

    await this.enqueue(
      "send-invoice",
      {
        to: clientSnapshot.email,
        fromName: fromNameFor(senderSnapshot.businessName),
        replyTo: senderSnapshot.email,
        businessName: senderSnapshot.businessName,
        number: invoice.number,
        amountDue: invoice.amountDue,
        currency: invoice.currency as CurrencyCode,
        dueOn,
        url: this.publicLinks.urlFor("invoices", token),
        attachments: [{ fileId: invoice.pdfFileId, fileName: invoicePdfFileName(invoice.number) }],
      },
      { idempotencyKey: invoiceId, ...LINK_JOB },
    );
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
