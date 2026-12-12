import { Processor } from "@nestjs/bullmq";
import type { Job } from "bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { FileProcessingService } from "./file-processing.service.js";
import { FilesMaintenanceService } from "./files-maintenance.service.js";
import {
  filesMaintenanceQueue,
  type FilesMaintenanceQueue,
  filesQueue,
  type FilesQueue,
} from "./files.queue.js";

@Processor(filesQueue.name, { concurrency: 4 })
export class FilesProcessor extends QueueProcessor<FilesQueue> {
  protected readonly definition = filesQueue;

  protected readonly handlers: JobHandlers<FilesQueue> = {
    "process-file": ({ fileId }, { job, signal }) =>
      this.fileProcessingService.process(fileId, { isLastAttempt: isLastAttempt(job), signal }),
  };

  constructor(private readonly fileProcessingService: FileProcessingService) {
    super();
  }
}

/** One job at a time: the jobs touch overlapping rows and are scheduled, not latency-bound. */
@Processor(filesMaintenanceQueue.name, { concurrency: 1 })
export class FilesMaintenanceProcessor extends QueueProcessor<FilesMaintenanceQueue> {
  protected readonly definition = filesMaintenanceQueue;

  protected readonly handlers: JobHandlers<FilesMaintenanceQueue> = {
    "expire-pending": (_data, { signal }) => this.filesMaintenanceService.expirePending(signal),
    "reconcile-processing": (_data, { signal }) =>
      this.filesMaintenanceService.reconcileProcessing(signal),
    "cleanup-orphans": (_data, { signal }) => this.filesMaintenanceService.cleanupOrphans(signal),
    "purge-deleted": (_data, { signal }) => this.filesMaintenanceService.purgeDeleted(signal),
  };

  constructor(private readonly filesMaintenanceService: FilesMaintenanceService) {
    super();
  }
}

/** `attemptsMade` counts the attempts that already failed, so this run is number `attemptsMade + 1`. */
const isLastAttempt = (job: Job): boolean => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
