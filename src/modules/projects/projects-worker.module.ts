import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { ContractsModule } from "@/modules/contracts/contracts.module.js";
import { ProjectsMaintenanceService } from "./projects-maintenance.service.js";
import { ProjectsHandlers } from "./projects.handlers.js";
import { ProjectsModule } from "./projects.module.js";
import { ProjectsMaintenanceProcessor } from "./projects.processors.js";
import { projectsMaintenanceQueue } from "./projects.queue.js";
import { ProjectsRepository } from "./projects.repository.js";
import { ProjectsMaintenanceScheduler } from "./projects.scheduler.js";

@Module({
  imports: [ProjectsModule, ContractsModule, QueueModule.register(projectsMaintenanceQueue)],
  providers: [
    ProjectsRepository,
    ProjectsHandlers,
    ProjectsMaintenanceService,
    ProjectsMaintenanceProcessor,
    ProjectsMaintenanceScheduler,
  ],
})
export class ProjectsWorkerModule {}
