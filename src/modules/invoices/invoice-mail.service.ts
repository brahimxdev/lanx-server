import { Inject, Injectable, Logger } from "@nestjs/common";
import { appConfig, type AppConfig } from "@/config/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { InjectProducer, JobAlreadyFailedError, type QueueProducer } from "@/core/queues/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { InvoicesRepository } from "./invoices.repository.js";

@Injectable()
export class InvoiceMailService {
  private readonly logger = new Logger(InvoiceMailService.name);

  constructor(
    private readonly invoicesRepository: InvoicesRepository,
    private readonly clientsService: ClientsService,
    private readonly usersService: UsersService,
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

    try {
      await this.mail.enqueue(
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
    } catch (err) {
      if (!(err instanceof JobAlreadyFailedError)) throw err;
      this.logger.warn("Mail job failed before; not sending again", {
        job: "send-invoice-drafted",
        key: invoiceId,
      });
    }
  }
}
