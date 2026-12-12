import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { StorageDisk, type StorageSignalOptions } from "@nestjs/storage";
import type { Database } from "@/core/database/database.types.js";
import {
  InjectPrivateDisk,
  InjectPublicDisk,
  isPrivatePurpose,
  privateKey,
} from "@/core/storage/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { allowedFrom } from "./domain/file-status.js";
import {
  cutoffBefore,
  isRepeatedlyReconciled,
  MAINTENANCE_BATCH_SIZE,
  ORPHAN_AFTER_MS,
  PURGE_AFTER_MS,
  STUCK_PROCESSING_MS,
} from "./domain/maintenance.js";
import { UPLOAD_GRACE_MS } from "./domain/upload-completion.js";
import { filesQueue, type FilesQueue } from "./files.queue.js";
import { FilesRepository } from "./files.repository.js";
import type { FileRow } from "./files.tables.js";

export interface ReconcileResult {
  reenqueued: number;
  failed: number;
}

/** Worker only: the scheduled jobs that expire, reconcile, clean up and purge files. */
@Injectable()
export class FilesMaintenanceService {
  private readonly logger = new Logger(FilesMaintenanceService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly filesRepository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    @InjectPublicDisk() private readonly publicDisk: StorageDisk,
    private readonly clock: Clock,
    @InjectProducer(filesQueue) private readonly queue: QueueProducer<FilesQueue>,
  ) {}

  async expirePending(signal?: AbortSignal): Promise<number> {
    const cutoff = cutoffBefore(this.clock.now(), UPLOAD_GRACE_MS);
    let expired = 0;

    await this.inBatches(signal, async () => {
      const batch = await this.filesRepository.findExpiredPending(cutoff, MAINTENANCE_BATCH_SIZE);
      for (const file of batch) {
        const row = await this.filesRepository.updateStatus(
          this.db,
          file.id,
          allowedFrom("expire"),
          {
            status: "expired",
            stagingKey: null,
          },
        );
        if (!row) continue;
        expired++;
        await this.deleteStaging(file);
      }
      return batch.length;
    });

    this.logger.log(`Expired ${expired} pending uploads`);
    return expired;
  }

  async reconcileProcessing(signal?: AbortSignal): Promise<ReconcileResult> {
    const now = this.clock.now();
    const cutoff = cutoffBefore(now, STUCK_PROCESSING_MS);
    const result: ReconcileResult = { reenqueued: 0, failed: 0 };
    let afterId: string | null = null;

    await this.inBatches(signal, async () => {
      const batch = await this.filesRepository.findStuckProcessing(
        cutoff,
        MAINTENANCE_BATCH_SIZE,
        afterId,
      );
      afterId = batch.at(-1)?.id ?? afterId;

      const uploads = batch.filter((file) => file.source === "upload");
      await this.reenqueue(uploads, now);
      result.reenqueued += uploads.length;

      for (const file of batch) {
        if (file.source === "system" && (await this.failSystemFile(file))) result.failed++;
      }
      return batch.length;
    });

    this.logger.log(
      `Reconciled processing files: ${result.reenqueued} re-enqueued, ${result.failed} system files failed`,
    );
    return result;
  }

  async cleanupOrphans(signal?: AbortSignal): Promise<number> {
    const now = this.clock.now();
    const cutoff = cutoffBefore(now, ORPHAN_AFTER_MS);
    let deleted = 0;

    await this.inBatches(signal, async () => {
      const batch = await this.filesRepository.findOrphans(cutoff, MAINTENANCE_BATCH_SIZE);
      for (const file of batch) {
        if (await this.filesRepository.deleteOrphan(this.db, file.id, now)) deleted++;
      }
      return batch.length;
    });

    this.logger.log(`Deleted ${deleted} orphaned files`);
    return deleted;
  }

  async purgeDeleted(signal?: AbortSignal): Promise<number> {
    const now = this.clock.now();
    const cutoff = cutoffBefore(now, PURGE_AFTER_MS);
    const io: StorageSignalOptions = signal ? { signal } : {};
    let purged = 0;

    await this.inBatches(signal, async () => {
      const batch = await this.filesRepository.findPurgeable(cutoff, MAINTENANCE_BATCH_SIZE);
      for (const file of batch) {
        await this.deleteObjects(file, io);
        const row = await this.filesRepository.updateStatus(
          this.db,
          file.id,
          allowedFrom("purge"),
          {
            status: "deleted",
            purgedAt: now,
          },
        );
        if (row) purged++;
      }
      return batch.length;
    });

    this.logger.log(`Purged the objects of ${purged} deleted files`);
    return purged;
  }

  private async inBatches(
    signal: AbortSignal | undefined,
    work: () => Promise<number>,
  ): Promise<void> {
    while (!signal?.aborted) {
      const size = await work();
      if (size < MAINTENANCE_BATCH_SIZE) return;
    }
    this.logger.warn("Maintenance run stopped at its time limit; the next run continues");
  }

  private async reenqueue(uploads: readonly FileRow[], now: Date): Promise<void> {
    await this.queue.enqueueBulk(
      uploads.map((file) => ({
        name: "process-file" as const,
        data: { fileId: file.id },
        options: { idempotencyKey: file.id },
      })),
    );

    for (const file of uploads) {
      if (isRepeatedlyReconciled(file.completedAt, now)) {
        this.logger.warn(`File ${file.id} is still processing after being reconciled before`);
      }
    }
  }

  private async failSystemFile(file: FileRow): Promise<boolean> {
    const rejected = await this.filesRepository.updateStatus(
      this.db,
      file.id,
      allowedFrom("reject"),
      {
        status: "rejected",
        rejectionReason: "processing_failed",
      },
    );
    if (!rejected) return false;

    this.logger.warn(`System file ${file.id} of owner ${file.ownerId} (${file.purpose}) failed`);
    if (isPrivatePurpose(file.purpose)) {
      const key = privateKey(file.ownerId, file.purpose, file.id);
      await this.privateDisk.delete(key).catch((error: unknown) => {
        this.logger.warn(
          `Could not delete the object of failed system file ${file.id}: ${String(error)}`,
        );
      });
    }
    return true;
  }

  private async deleteObjects(file: FileRow, io: StorageSignalOptions): Promise<void> {
    if (file.storageKey) {
      const disk = file.visibility === "public" ? this.publicDisk : this.privateDisk;
      await disk.delete(file.storageKey, io);
    }
    if (file.stagingKey) await this.privateDisk.delete(file.stagingKey, io);
  }

  private async deleteStaging(file: FileRow): Promise<void> {
    if (!file.stagingKey) return;
    await this.privateDisk.delete(file.stagingKey).catch((error: unknown) => {
      this.logger.warn(`Could not delete the staging object of file ${file.id}: ${String(error)}`);
    });
  }
}
