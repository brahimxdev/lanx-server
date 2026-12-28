import { Module } from "@nestjs/common";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { mailQueue, type MailQueue } from "@/core/mail/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { getProducerToken } from "@/core/queues/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { InvoiceMailService } from "@/modules/invoices/invoice-mail.service.js";
import { InvoicesMaintenanceService } from "@/modules/invoices/invoices-maintenance.service.js";
import { InvoicesController } from "@/modules/invoices/invoices.controller.js";
import { InvoicesHandlers } from "@/modules/invoices/invoices.handlers.js";
import { PublicInvoicesController } from "@/modules/invoices/invoices.public.controller.js";
import { invoicingQueue, type InvoicingQueue } from "@/modules/invoices/invoices.queue.js";
import { InvoicesRepository } from "@/modules/invoices/invoices.repository.js";
import { InvoicesService } from "@/modules/invoices/invoices.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { FakeQueueProducer } from "../fakes/queue-producer.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { inMemoryFilesService } from "./files-service.js";
import { TestProjectsModule } from "./projects-app.js";

// InvoicesModule imports FilesModule, whose storage disks the HTTP test app doesn't load.
@Module({
  imports: [ClientsModule, UsersModule, TestProjectsModule, OutboxCoreModule.forRoot("api")],
  controllers: [InvoicesController, PublicInvoicesController],
  providers: [InvoicesRepository, InvoicesService, inMemoryFilesService],
  exports: [InvoicesService],
})
export class TestInvoicesModule {}

export const createInvoicesTestApp = (db: TestDatabase): Promise<AuthTestApp> =>
  createAuthTestApp(db, {
    imports: [
      NumberingModule,
      ActivityModule,
      TestInvoicesModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });

export interface InvoicesWorkerTestApp extends AuthTestApp {
  mail: FakeQueueProducer<MailQueue>;
  invoicing: FakeQueueProducer<InvoicingQueue>;
}

export const createInvoicesWorkerTestApp = async (
  db: TestDatabase,
): Promise<InvoicesWorkerTestApp> => {
  const mail = new FakeQueueProducer<MailQueue>();
  const invoicing = new FakeQueueProducer<InvoicingQueue>();

  @Module({
    imports: [TestInvoicesModule, TestProjectsModule, ClientsModule, UsersModule],
    providers: [
      InvoicesRepository,
      InvoicesHandlers,
      InvoiceMailService,
      InvoicesMaintenanceService,
      { provide: getProducerToken(mailQueue), useValue: mail.asProducer() },
      { provide: getProducerToken(invoicingQueue), useValue: invoicing.asProducer() },
    ],
  })
  class TestInvoicesWorkerModule {}

  const testApp = await createAuthTestApp(db, {
    imports: [
      NumberingModule,
      ActivityModule,
      OutboxCoreModule.forRoot("api"),
      TestInvoicesWorkerModule,
    ],
  });
  return { ...testApp, mail, invoicing };
};
