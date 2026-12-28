import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { ProjectsModule } from "@/modules/projects/projects.module.js";
import { InvoicesMaintenanceService } from "./invoices-maintenance.service.js";
import { InvoicesHandlers } from "./invoices.handlers.js";
import { InvoicesModule } from "./invoices.module.js";
import { InvoicingMaintenanceProcessor } from "./invoices.processors.js";
import { invoicingMaintenanceQueue } from "./invoices.queue.js";
import { InvoicingMaintenanceScheduler } from "./invoices.scheduler.js";

@Module({
  imports: [InvoicesModule, ProjectsModule, QueueModule.register(invoicingMaintenanceQueue)],
  providers: [
    InvoicesHandlers,
    InvoicesMaintenanceService,
    InvoicingMaintenanceProcessor,
    InvoicingMaintenanceScheduler,
  ],
})
export class InvoicesWorkerModule {}
