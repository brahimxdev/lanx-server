import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, type JobName, QueueProducer } from "@/core/queues/index.js";
import { filesMaintenanceQueue, type FilesMaintenanceQueue } from "./files.queue.js";

interface MaintenanceSchedule {
  id: string;
  pattern: string;
  job: JobName<FilesMaintenanceQueue>;
}

export const FILES_MAINTENANCE_SCHEDULES: readonly MaintenanceSchedule[] = [
  { id: "files-reconcile-processing", pattern: "*/15 * * * *", job: "reconcile-processing" },
  { id: "files-expire-pending", pattern: "0 * * * *", job: "expire-pending" },
  { id: "files-cleanup-orphans", pattern: "0 2 * * *", job: "cleanup-orphans" },
  { id: "files-purge-deleted", pattern: "0 3 * * *", job: "purge-deleted" },
];

/**
 * Upserts the BullMQ job schedulers when the worker boots. The scheduler id is the identity, so
 * restarts and extra workers don't add schedulers, and BullMQ creates one job per tick.
 */
@Injectable()
export class FilesMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(filesMaintenanceQueue)
    private readonly producer: QueueProducer<FilesMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const { id, pattern, job } of FILES_MAINTENANCE_SCHEDULES) {
      await this.producer.schedule(id, { pattern, tz: "UTC" }, { name: job, data: {} });
    }
  }
}
