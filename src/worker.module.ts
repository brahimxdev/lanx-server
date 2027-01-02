import { Module } from "@nestjs/common";
import { ResilienceModule } from "@nestjs/resilience";
import { AppConfigModule } from "./config/config.module.js";
import { BachsModule } from "./core/bachs/index.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";
import { IdempotencyCoreModule } from "./core/idempotency/index.js";
import { OutboxCoreModule } from "./core/outbox/index.js";
import { PublicLinksModule } from "./core/public-links/index.js";
import { NumberingModule } from "./core/numbering/index.js";
import { ActivityModule } from "./core/activity/index.js";
import { PdfModule } from "./core/pdf/index.js";
import { QueueCoreModule } from "./core/queues/index.js";
import { MailWorkerModule } from "./core/mail/index.js";
import { AppStorageModule } from "./core/storage/index.js";
import { TimeModule } from "./core/time/index.js";
import { observeModule } from "./core/observability/observe.js";
import { AuthWorkerModule } from "./modules/auth/auth-worker.module.js";
import { AccountExistsMail } from "./modules/auth/templates/account-exists.mail.js";
import { PasswordResetMail } from "./modules/auth/templates/password-reset.mail.js";
import { VerifyEmailMail } from "./modules/auth/templates/verify-email.mail.js";
import { ContractsWorkerModule } from "./modules/contracts/contracts-worker.module.js";
import { FilesMailAttachmentLoader } from "./modules/files/files-mail-attachment.loader.js";
import { FilesWorkerModule } from "./modules/files/files-worker.module.js";
import { InvoicesWorkerModule } from "./modules/invoices/invoices-worker.module.js";
import { PaymentsWorkerModule } from "./modules/payments/payments-worker.module.js";
import { ProjectsWorkerModule } from "./modules/projects/projects-worker.module.js";
import { ProposalsWorkerModule } from "./modules/proposals/proposals-worker.module.js";
import { ContractSentMail } from "./modules/contracts/templates/contract-sent.mail.js";
import { ContractSignedMail } from "./modules/contracts/templates/contract-signed.mail.js";
import { InvoiceDraftedMail } from "./modules/invoices/templates/invoice-drafted.mail.js";
import { InvoiceSentMail } from "./modules/invoices/templates/invoice-sent.mail.js";
import { ProposalAcceptedMail } from "./modules/proposals/templates/proposal-accepted.mail.js";
import { ProposalDeclinedMail } from "./modules/proposals/templates/proposal-declined.mail.js";
import { ProposalSentMail } from "./modules/proposals/templates/proposal-sent.mail.js";
import { WelcomeMail } from "./modules/users/templates/welcome.mail.js";

@Module({
  imports: [
    AppConfigModule,
    // First after config: before every BullMQ module, so jobs running at shutdown are reported.
    observeModule("lanx-worker"),
    TimeModule,
    PublicLinksModule,
    NumberingModule,
    ActivityModule,
    PdfModule,
    DatabaseModule.forRoot("worker"),
    AppCacheModule.forRoot("worker"),
    QueueCoreModule.forRoot("worker"),
    OutboxCoreModule.forRoot("worker"),
    IdempotencyCoreModule.forRoot("worker"),
    ResilienceModule.forRoot(),
    BachsModule,
    AppStorageModule.forRoot("worker"),
    MailWorkerModule.forRoot({
      templates: {
        "send-welcome": WelcomeMail,
        "send-account-exists": AccountExistsMail,
        "send-verify-email": VerifyEmailMail,
        "send-password-reset": PasswordResetMail,
        "send-proposal": ProposalSentMail,
        "send-proposal-accepted": ProposalAcceptedMail,
        "send-proposal-declined": ProposalDeclinedMail,
        "send-contract": ContractSentMail,
        "send-contract-signed": ContractSignedMail,
        "send-invoice": InvoiceSentMail,
        "send-invoice-drafted": InvoiceDraftedMail,
      },
      attachments: { imports: [FilesWorkerModule], loader: FilesMailAttachmentLoader },
    }),
    FilesWorkerModule,
    AuthWorkerModule,
    ProposalsWorkerModule,
    ContractsWorkerModule,
    ProjectsWorkerModule,
    InvoicesWorkerModule,
    PaymentsWorkerModule,
  ],
})
export class WorkerModule {}
