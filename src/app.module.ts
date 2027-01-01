import { Module } from "@nestjs/common";
import { ResilienceModule } from "@nestjs/resilience";
import { AppConfigModule } from "./config/config.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";
import { BachsModule } from "./core/bachs/index.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { HealthModule } from "./core/health/index.js";
import { observeModule } from "./core/observability/observe.js";
import { ErrorsModule } from "./core/errors/index.js";
import { HttpCoreModule, ThrottlingModule } from "./core/http/index.js";
import { MailModule } from "./core/mail/index.js";
import { IdempotencyCoreModule } from "./core/idempotency/index.js";
import { OutboxCoreModule } from "./core/outbox/index.js";
import { QueueCoreModule } from "./core/queues/index.js";
import { PublicLinksModule } from "./core/public-links/index.js";
import { NumberingModule } from "./core/numbering/index.js";
import { ActivityModule } from "./core/activity/index.js";
import { ReferenceModule } from "./core/reference/index.js";
import { AppStorageModule } from "./core/storage/index.js";
import { TimeModule } from "./core/time/index.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { ClientsModule } from "./modules/clients/clients.module.js";
import { ContractsModule } from "./modules/contracts/contracts.module.js";
import { InvoicesModule } from "./modules/invoices/invoices.module.js";
import { PaymentsWebhooksModule } from "./modules/payments/payments-webhooks.module.js";
import { PaymentsModule } from "./modules/payments/payments.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { ProposalsModule } from "./modules/proposals/proposals.module.js";
import { FilesModule } from "./modules/files/files.module.js";
import { UsersModule } from "./modules/users/users.module.js";

@Module({
  imports: [
    AppConfigModule,
    // First after config: before every BullMQ module, so jobs running at shutdown are reported.
    observeModule("lanx-api"),
    TimeModule,
    PublicLinksModule,
    NumberingModule,
    ActivityModule,
    HttpCoreModule,
    // The authentication guard must run before the throttler's: its `user` set reads
    // `request.user`. Global guards run in import order (TRD §9 row 28).
    AuthModule,
    ThrottlingModule,
    ErrorsModule,
    DatabaseModule.forRoot("api"),
    AppCacheModule.forRoot("api"),
    QueueCoreModule.forRoot("api"),
    OutboxCoreModule.forRoot("api"),
    IdempotencyCoreModule.forRoot("api"),
    ResilienceModule.forRoot(),
    BachsModule,
    AppStorageModule.forRoot("api"),
    MailModule,
    HealthModule,
    ReferenceModule,
    FilesModule,
    UsersModule,
    ClientsModule,
    ProposalsModule,
    ContractsModule,
    ProjectsModule,
    InvoicesModule,
    PaymentsModule,
    PaymentsWebhooksModule,
  ],
})
export class AppModule {}
