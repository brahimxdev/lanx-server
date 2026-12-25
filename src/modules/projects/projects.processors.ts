import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { ProjectsMaintenanceService } from "./projects-maintenance.service.js";
import { projectsMaintenanceQueue, type ProjectsMaintenanceQueue } from "./projects.queue.js";

@Processor(projectsMaintenanceQueue.name, { concurrency: 1 })
export class ProjectsMaintenanceProcessor extends QueueProcessor<ProjectsMaintenanceQueue> {
  protected readonly definition = projectsMaintenanceQueue;

  protected readonly handlers: JobHandlers<ProjectsMaintenanceQueue> = {
    "reconcile-contracts": (_data, { signal }) =>
      this.projectsMaintenanceService.reconcileContracts(signal),
  };

  constructor(private readonly projectsMaintenanceService: ProjectsMaintenanceService) {
    super();
  }
}
