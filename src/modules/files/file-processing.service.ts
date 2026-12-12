import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { StorageDisk, StorageFileNotFoundError, type StorageSignalOptions } from "@nestjs/storage";
import { fileTypeFromBuffer } from "file-type";
import type { Database } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  type FileProcessing,
  getPurpose,
  type ImageProcessing,
  InjectPrivateDisk,
  InjectPublicDisk,
  isPrivatePurpose,
  isPublicPurpose,
  privateKey,
  publicKey,
  type SystemPurpose,
} from "@/core/storage/index.js";
import { checkPdf, ContentRejectedError, processImage } from "@/core/storage/processing/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import { Clock } from "@/core/time/index.js";
import { cleanOriginalName } from "./domain/file-names.js";
import { allowedFrom, type FileRejectionReason, readyStorageKey } from "./domain/file-status.js";
import {
  cutoffBefore,
  isRepeatedlyReconciled,
  MAINTENANCE_BATCH_SIZE,
  ORPHAN_AFTER_MS,
  PURGE_AFTER_MS,
  STUCK_PROCESSING_MS,
} from "./domain/maintenance.js";
import { checkSniffedType } from "./domain/type-check.js";
import { UPLOAD_GRACE_MS } from "./domain/upload-completion.js";
import { filesQueue, type FilesQueue } from "./files.queue.js";
import { FilesRepository } from "./files.repository.js";
import type { FileRow } from "./files.tables.js";

export interface ProcessFileOptions {
  isLastAttempt: boolean;
  signal?: AbortSignal;
}

/** A file the worker generated itself (an invoice or contract PDF). */
export interface StoreSystemFileArgs {
  ownerId: string;
  purpose: SystemPurpose;
  body: Buffer;
  contentType: "application/pdf";
  fileName: string;
}

/** Bytes that passed the checks, ready to be stored. */
interface CleanContent {
  bytes: Buffer;
  contentType: string;
  width: number | null;
  height: number | null;
  unchanged: boolean;
}

interface StoredFile {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  width: number | null;
  height: number | null;
}

type Outcome = { rejected: FileRejectionReason } | { stored: StoredFile };

export interface ReconcileResult {
  reenqueued: number;
  failed: number;
}

const PDF_TYPE = "application/pdf";
const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable";

const isImageProcessing = (processing: FileProcessing): processing is ImageProcessing =>
  processing.startsWith("image-");

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

@Injectable()
export class FileProcessingService {
  private readonly logger = new Logger(FileProcessingService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly filesRepository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    @InjectPublicDisk() private readonly publicDisk: StorageDisk,
    private readonly clock: Clock,
    @InjectProducer(filesQueue) private readonly queue: QueueProducer<FilesQueue>,
  ) {}


  async process(fileId: string, { isLastAttempt, signal }: ProcessFileOptions): Promise<void> {
    const file = await this.filesRepository.findById(fileId);
    if (!file || file.status !== "processing") return;
    if (file.source !== "upload") {
      this.logger.warn(`File ${file.id} is a system file; it isn't processed from staging`);
      return;
    }

    try {
      const outcome = await this.checkAndPromote(file, signal ? { signal } : {});
      if ("rejected" in outcome) await this.reject(file, outcome.rejected);
      else await this.markReady(file, outcome.stored);
    } catch (error) {
      if (await this.finishedElsewhere(file.id)) return;
      if (isLastAttempt) await this.reject(file, "processing_failed");
      throw error;
    }
  }

  async storeSystemFile(args: StoreSystemFileArgs): Promise<{ fileId: string }> {
    const { ownerId, purpose, body, contentType, fileName } = args;
    const policy = getPurpose(purpose);
    if (body.length > policy.maxBytes) {
      throw new Error(
        `A ${purpose} of ${body.length} bytes is over the ${policy.maxBytes}-byte cap`,
      );
    }

    const file = await this.filesRepository.insertSystemFile(this.db, {
      ownerId,
      purpose,
      visibility: policy.visibility,
      originalName: cleanOriginalName(fileName),
      declaredContentType: contentType,
      declaredSizeBytes: body.length,
    });

    const storageKey = privateKey(ownerId, purpose, file.id);
    await this.privateDisk.put(storageKey, body, { contentType });

    const ready = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("mark_ready"), {
      status: "ready",
      storageKey,
      contentType,
      sizeBytes: body.length,
      checksumSha256: sha256(body),
      readyAt: this.clock.now(),
    });
    if (!ready) {
      await this.privateDisk.delete(storageKey).catch((error: unknown) => {
        this.logger.warn(
          `Could not delete the object of abandoned file ${file.id}: ${String(error)}`,
        );
      });
      throw new Error(`System file ${file.id} left processing before it was stored`);
    }

    this.logger.log(`System file ${file.id} of owner ${ownerId} (${purpose}) is ready`);
    return { fileId: file.id };
  }

  async openReadStream(fileId: string): Promise<Readable> {
    const file = await this.filesRepository.findById(fileId);
    if (!file) throw new AppException(PlatformErrors.NOT_FOUND, { detail: "File not found." });

    const disk = file.visibility === "public" ? this.publicDisk : this.privateDisk;
    const { body } = await disk.get(readyStorageKey(file));
    return body;
  }

  async expirePending(signal?: AbortSignal): Promise<number> {
    const cutoff = cutoffBefore(this.clock.now(), UPLOAD_GRACE_MS);
    let expired = 0;

    await this.inBatches(signal, async () => {
      const batch = await this.filesRepository.findExpiredPending(cutoff, MAINTENANCE_BATCH_SIZE);
      for (const file of batch) {
        const row = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("expire"), {
          status: "expired",
          stagingKey: null,
        });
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
        const row = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("purge"), {
          status: "deleted",
          purgedAt: now,
        });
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
    const rejected = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("reject"), {
      status: "rejected",
      rejectionReason: "processing_failed",
    });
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

  private async checkAndPromote(file: FileRow, io: StorageSignalOptions): Promise<Outcome> {
    const stagingKey = file.stagingKey;
    const original = stagingKey ? await this.readStaged(stagingKey, io) : null;
    if (!stagingKey || !original) return { rejected: "corrupt" };

    const policy = getPurpose(file.purpose);
    const sniffed = (await fileTypeFromBuffer(original))?.mime;
    if (sniffed === undefined) return { rejected: "type_not_allowed" };
    const typeCheck = checkSniffedType(policy.allowedTypes, file.declaredContentType, sniffed);
    if (typeCheck !== "ok") return { rejected: typeCheck };

    let content: CleanContent;
    try {
      content = await this.clean(original, sniffed, policy.processing);
    } catch (error) {
      if (error instanceof ContentRejectedError) return { rejected: error.reason };
      throw error;
    }

    const storageKey = await this.promote(file, stagingKey, content, io);
    return {
      stored: {
        storageKey,
        contentType: content.contentType,
        sizeBytes: content.bytes.length,
        checksumSha256: sha256(content.bytes),
        width: content.width,
        height: content.height,
      },
    };
  }

  private async readStaged(key: string, io: StorageSignalOptions): Promise<Buffer | null> {
    try {
      return await this.privateDisk.getBuffer(key, io);
    } catch (error) {
      if (error instanceof StorageFileNotFoundError) return null;
      throw error;
    }
  }

  private async clean(
    original: Buffer,
    sniffedType: string,
    processing: FileProcessing,
  ): Promise<CleanContent> {
    if (sniffedType === PDF_TYPE) {
      const bytes = await checkPdf(original);
      return { bytes, contentType: PDF_TYPE, width: null, height: null, unchanged: true };
    }
    if (!isImageProcessing(processing)) {
      throw new Error(`No image processing for "${processing}" (sniffed ${sniffedType})`);
    }
    const image = await processImage(original, processing);
    return { ...image, unchanged: false };
  }

  private async promote(
    file: FileRow,
    stagingKey: string,
    content: CleanContent,
    io: StorageSignalOptions,
  ): Promise<string> {
    const { id, ownerId, purpose } = file;

    if (isPublicPurpose(purpose)) {
      const key = publicKey(purpose, id);
      await this.publicDisk.put(key, content.bytes, {
        ...io,
        contentType: content.contentType,
        cacheControl: PUBLIC_CACHE_CONTROL,
      });
      return key;
    }

    const key = privateKey(ownerId, purpose, id);
    if (content.unchanged) {
      await this.privateDisk.copy(stagingKey, key, io);
    } else {
      await this.privateDisk.put(key, content.bytes, { ...io, contentType: content.contentType });
    }
    return key;
  }
  private async markReady(file: FileRow, stored: StoredFile): Promise<void> {
    const ready = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("mark_ready"), {
      status: "ready",
      ...stored,
      readyAt: this.clock.now(),
      stagingKey: null,
    });
    if (!ready) return;

    this.logger.log(`File ${file.id} of owner ${file.ownerId} (${file.purpose}) is ready`);
    await this.deleteStaging(file);
  }

  private async reject(file: FileRow, reason: FileRejectionReason): Promise<void> {
    const rejected = await this.filesRepository.updateStatus(this.db, file.id, allowedFrom("reject"), {
      status: "rejected",
      rejectionReason: reason,
      stagingKey: null,
    });
    if (!rejected) return;

    this.logger.log(
      `File ${file.id} of owner ${file.ownerId} (${file.purpose}) rejected: ${reason}`,
    );
    await this.deleteStaging(file);
  }

  private async deleteStaging(file: FileRow): Promise<void> {
    if (!file.stagingKey) return;
    await this.privateDisk.delete(file.stagingKey).catch((error: unknown) => {
      this.logger.warn(`Could not delete the staging object of file ${file.id}: ${String(error)}`);
    });
  }

  /** Whether a concurrent run already took the file out of `processing`, making this failure moot. */
  private async finishedElsewhere(fileId: string): Promise<boolean> {
    const current = await this.filesRepository.findById(fileId).catch(() => null);
    return current !== null && current.status !== "processing";
  }
}
