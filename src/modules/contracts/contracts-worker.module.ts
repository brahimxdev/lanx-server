import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { FilesWorkerModule } from "@/modules/files/files-worker.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { ContractPdfService } from "./contract-pdf.service.js";
import { ContractsHandlers } from "./contracts.handlers.js";
import { ContractsModule } from "./contracts.module.js";
import { ContractsMaintenanceProcessor, ContractsProcessor } from "./contracts.processors.js";
import { contractsMaintenanceQueue, contractsQueue } from "./contracts.queue.js";
import { ContractsRepository } from "./contracts.repository.js";
import { ContractsMaintenanceScheduler } from "./contracts.scheduler.js";

@Module({
  imports: [
    ContractsModule,
    FilesWorkerModule,
    UsersModule,
    QueueModule.register(contractsQueue, contractsMaintenanceQueue),
  ],
  providers: [
    ContractsRepository,
    ContractsHandlers,
    ContractPdfService,
    ContractsProcessor,
    ContractsMaintenanceProcessor,
    ContractsMaintenanceScheduler,
  ],
})
export class ContractsWorkerModule {}
