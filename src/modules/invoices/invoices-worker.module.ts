import { Module } from "@nestjs/common";
import { mailQueue } from "@/core/mail/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { FilesWorkerModule } from "@/modules/files/files-worker.module.js";
import { ProjectsModule } from "@/modules/projects/projects.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { InvoiceMailService } from "./invoice-mail.service.js";
import { InvoicePdfService } from "./invoice-pdf.service.js";
import { InvoicesMaintenanceService } from "./invoices-maintenance.service.js";
import { InvoicesHandlers } from "./invoices.handlers.js";
import { InvoicesModule } from "./invoices.module.js";
import { InvoicingMaintenanceProcessor, InvoicingProcessor } from "./invoices.processors.js";
import { invoicingMaintenanceQueue, invoicingQueue } from "./invoices.queue.js";
import { InvoicesRepository } from "./invoices.repository.js";
import { InvoicingMaintenanceScheduler } from "./invoices.scheduler.js";

@Module({
  imports: [
    InvoicesModule,
    ProjectsModule,
    ClientsModule,
    UsersModule,
    FilesWorkerModule,
    QueueModule.register(invoicingQueue, invoicingMaintenanceQueue, mailQueue),
  ],
  providers: [
    InvoicesRepository,
    InvoicesHandlers,
    InvoiceMailService,
    InvoicePdfService,
    InvoicesMaintenanceService,
    InvoicingProcessor,
    InvoicingMaintenanceProcessor,
    InvoicingMaintenanceScheduler,
  ],
})
export class InvoicesWorkerModule {}
