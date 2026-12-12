import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { FileProcessingService } from "./file-processing.service.js";
import { FilesHandlers } from "./files.handlers.js";
import { FilesModule } from "./files.module.js";
import { FilesMaintenanceProcessor, FilesProcessor } from "./files.processors.js";
import { filesMaintenanceQueue, filesQueue } from "./files.queue.js";
import { FilesRepository } from "./files.repository.js";
import { FilesMaintenanceScheduler } from "./files.scheduler.js";

@Module({
  imports: [FilesModule, QueueModule.register(filesQueue, filesMaintenanceQueue)],
  providers: [
    FilesRepository,
    FileProcessingService,
    FilesHandlers,
    FilesProcessor,
    FilesMaintenanceProcessor,
    FilesMaintenanceScheduler,
  ],
  exports: [FilesModule, FileProcessingService],
})
export class FilesWorkerModule {}
