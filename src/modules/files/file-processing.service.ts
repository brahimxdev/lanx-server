import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { StorageDisk, StorageFileNotFoundError, type StorageSignalOptions } from "@nestjs/storage";
import { fileTypeFromBuffer } from "file-type";
import type { Database } from "@/core/database/database.types.js";
import {
  type FileProcessing,
  getPurpose,
  type ImageProcessing,
  InjectPrivateDisk,
  InjectPublicDisk,
  isPublicPurpose,
  privateKey,
  publicKey,
} from "@/core/storage/index.js";
import { checkPdf, ContentRejectedError, processImage } from "@/core/storage/processing/index.js";
import { Clock } from "@/core/time/index.js";
import { allowedFrom, type FileRejectionReason } from "./domain/file-status.js";
import { checkSniffedType } from "./domain/type-check.js";
import { FilesRepository } from "./files.repository.js";
import type { FileRow } from "./files.tables.js";

export interface ProcessFileOptions {
  isLastAttempt: boolean;
  signal?: AbortSignal;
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

const PDF_TYPE = "application/pdf";
const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable";

const isImageProcessing = (processing: FileProcessing): processing is ImageProcessing =>
  processing.startsWith("image-");

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Worker only: checks an uploaded file in staging and promotes it to its final key. */
@Injectable()
export class FileProcessingService {
  private readonly logger = new Logger(FileProcessingService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly filesRepository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    @InjectPublicDisk() private readonly publicDisk: StorageDisk,
    private readonly clock: Clock,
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
    const ready = await this.filesRepository.updateStatus(
      this.db,
      file.id,
      allowedFrom("mark_ready"),
      {
        status: "ready",
        ...stored,
        readyAt: this.clock.now(),
        stagingKey: null,
      },
    );
    if (!ready) return;

    this.logger.log(`File ${file.id} of owner ${file.ownerId} (${file.purpose}) is ready`);
    await this.deleteStaging(file);
  }

  private async reject(file: FileRow, reason: FileRejectionReason): Promise<void> {
    const rejected = await this.filesRepository.updateStatus(
      this.db,
      file.id,
      allowedFrom("reject"),
      {
        status: "rejected",
        rejectionReason: reason,
        stagingKey: null,
      },
    );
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
