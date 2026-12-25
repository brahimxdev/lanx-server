import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { projectsMaintenanceQueue, type ProjectsMaintenanceQueue } from "./projects.queue.js";

// The scheduler id is the identity, so restarts and extra workers don't add schedulers.
@Injectable()
export class ProjectsMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(projectsMaintenanceQueue)
    private readonly producer: QueueProducer<ProjectsMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "projects-reconcile-contracts",
      { pattern: "20 * * * *", tz: "UTC" },
      { name: "reconcile-contracts", data: {} },
    );
  }
}
