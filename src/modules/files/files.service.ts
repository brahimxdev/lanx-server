import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import {
  StorageDisk,
  type StorageFile,
  StorageFileNotFoundError,
  type StorageSignedUpload,
} from "@nestjs/storage";
import {
  filesConfig,
  type FilesConfig,
  storageConfig,
  type StorageConfig,
} from "@/config/index.js";
import type { Database, DbExecutor, Transaction } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import {
  type FilePurpose,
  getPurpose,
  InjectPrivateDisk,
  isAllowedDeclaredType,
  isUploadable,
  normalizeContentType,
  stagingKey,
} from "@/core/storage/index.js";
import { Clock } from "@/core/time/index.js";
import { cleanOriginalName } from "./domain/file-names.js";
import { formatBytes } from "./domain/file-sizes.js";
import {
  allowedFrom,
  assertReady,
  assertTransition,
  isUploadCompleted,
  readyStorageKey,
} from "./domain/file-status.js";
import { publicUrlOf } from "./domain/public-url.js";
import { isUploadWindowClosed, matchesDeclaredUpload } from "./domain/upload-completion.js";
import { FilesErrors } from "./files.errors.js";
import { fileUploaded } from "./files.events.js";
import { type FileAttachmentRef, FilesRepository } from "./files.repository.js";
import type { CreateUploadRequest, DownloadDisposition } from "./files.schemas.js";
import type { FileRow } from "./files.tables.js";

export interface CreatedUpload {
  file: FileRow;
  upload: StorageSignedUpload;
}

/** A signed GET for a private file. Never store or log the URL. */
export interface SignedDownload {
  url: string;
  expiresAt: Date;
}

export interface DownloadUrlOptions {
  disposition?: DownloadDisposition;
}

export interface ClaimFileArgs {
  ownerId: string;
  fileId: string;
  purpose: FilePurpose;
  ref: FileAttachmentRef;
}

export interface ReleaseFileArgs {
  ownerId: string;
  fileId: string;
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly filesRepository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    private readonly clock: Clock,
    @Inject(storageConfig.KEY) private readonly storageConfig: StorageConfig,
    @Inject(filesConfig.KEY) private readonly filesConfig: FilesConfig,
    private readonly events: DomainEvents,
  ) {}

  //  Records a `pending` upload and returns a presigned PUT to its staging key
  async createUpload(ownerId: string, input: CreateUploadRequest): Promise<CreatedUpload> {
    const { purpose, sizeBytes } = input;
    if (!isUploadable(purpose)) throw new AppException(FilesErrors.FILE_PURPOSE_NOT_UPLOADABLE);

    const policy = getPurpose(purpose);
    const contentType = normalizeContentType(input.contentType);

    if (!isAllowedDeclaredType(purpose, contentType)) {
      throw new AppException(FilesErrors.FILE_TYPE_NOT_ALLOWED, {
        detail: `${contentType} isn't allowed for ${purpose} files. Allowed: ${policy.allowedTypes.join(", ")}.`,
      });
    }

    if (sizeBytes > policy.maxBytes) {
      throw new AppException(FilesErrors.FILE_TOO_LARGE, {
        detail: `The file is ${formatBytes(sizeBytes)}, but ${purpose} files can be at most ${formatBytes(policy.maxBytes)}.`,
      });
    }

    const uploadExpiresAt = new Date(
      this.clock.now().getTime() + this.storageConfig.uploadUrlTtlSeconds * 1000,
    );

    const { file, key } = await this.db.transaction(async (tx) => {
      await this.filesRepository.lockOwnerUploads(tx, ownerId);

      const pendingCount = await this.filesRepository.countPendingForOwner(ownerId, tx);
      if (pendingCount >= this.filesConfig.maxPendingUploads) {
        throw new AppException(FilesErrors.FILE_TOO_MANY_PENDING);
      }
      const usedBytes = await this.filesRepository.sumQuotaBytesForOwner(ownerId, tx);
      if (usedBytes + sizeBytes > this.filesConfig.ownerQuotaBytes) {
        throw new AppException(FilesErrors.FILE_QUOTA_EXCEEDED);
      }

      const id = await this.filesRepository.newId(tx);
      const key = stagingKey(ownerId, id);
      const row = await this.filesRepository.insertPending(tx, {
        id,
        ownerId,
        purpose,
        visibility: policy.visibility,
        originalName: cleanOriginalName(input.fileName),
        declaredContentType: contentType,
        declaredSizeBytes: sizeBytes,
        stagingKey: key,
        uploadExpiresAt,
      });
      return { file: row, key };
    });

    const upload = await this.privateDisk.signedUpload(key, {
      contentType,
      contentLength: sizeBytes,
      expiresIn: this.storageConfig.uploadUrlExpiresIn,
    });

    return {
      file,
      upload: {
        ...upload,
        headers: uploadHeaders(upload.headers, contentType, sizeBytes),
        expiresAt: uploadExpiresAt,
      },
    };
  }

  // Confirms the browser's upload
  async completeUpload(ownerId: string, fileId: string): Promise<FileRow> {
    const file = await this.getOwnedFile(ownerId, fileId);
    if (isUploadCompleted(file.status)) return file;
    assertTransition(file.status, "complete");

    if (isUploadWindowClosed(file.uploadExpiresAt, this.clock.now())) {
      throw new AppException(FilesErrors.FILE_UPLOAD_EXPIRED);
    }

    const stagedKey = requireStagingKey(file);
    const staged = await this.statStagedUpload(stagedKey);
    if (!matchesDeclaredUpload(file, staged)) {
      await this.rejectMismatchedUpload(file.id, stagedKey);
      throw new AppException(FilesErrors.FILE_UPLOAD_MISMATCH, {
        detail: `Expected ${file.declaredContentType} of ${file.declaredSizeBytes} bytes, but the upload is ${staged.contentType} of ${staged.size} bytes.`,
      });
    }

    const completed = await this.db.transaction(async (tx) => {
      const row = await this.filesRepository.updateStatus(tx, file.id, allowedFrom("complete"), {
        status: "processing",
        completedAt: this.clock.now(),
      });

      if (row) {
        await this.events.add(tx, fileUploaded, {
          key: row.id,
          payload: { fileId: row.id, ownerId },
        });
      }
      return row;
    });
    if (completed) return completed;

    // A concurrent request moved the file first: answer with where it ended up.
    const current = await this.getOwnedFile(ownerId, fileId);
    if (isUploadCompleted(current.status)) return current;
    assertTransition(current.status, "complete");
    return current;
  }

  async getFile(ownerId: string, fileId: string): Promise<FileRow> {
    return this.getOwnedFile(ownerId, fileId);
  }

  async createDownloadUrl(
    ownerId: string,
    fileId: string,
    { disposition = "inline" }: DownloadUrlOptions = {},
  ): Promise<SignedDownload> {
    const file = await this.getOwnedFile(ownerId, fileId);
    if (file.visibility === "public") throw new AppException(FilesErrors.FILE_IS_PUBLIC);
    const storageKey = readyStorageKey(file);

    const expiresAt = new Date(
      this.clock.now().getTime() + this.storageConfig.downloadUrlTtlSeconds * 1000,
    );
    const url = await this.privateDisk.signedUrl(storageKey, {
      expiresIn: this.storageConfig.downloadUrlExpiresIn,
      filename: file.originalName,
      disposition,
    });
    return { url, expiresAt };
  }

  /** The CDN URL of a public, `ready` file (avatars, logos) for another module's DTO; otherwise `null`. */
  async publicUrlFor(ownerId: string, fileId: string): Promise<string | null> {
    const file = await this.getOwnedFile(ownerId, fileId);
    return publicUrlOf(file, this.storageConfig.buckets.public.baseUrl);
  }

  /**
   * Attaches a `ready` file to the caller's record. Call it inside the transaction that stores
   * the `file_id`, so both commit or roll back together. Claiming it again for the same record
   * is a no-op.
   */
  async claim(tx: Transaction, { ownerId, fileId, purpose, ref }: ClaimFileArgs): Promise<void> {
    const claimed = await this.filesRepository.claimForOwner(
      tx,
      ownerId,
      fileId,
      purpose,
      ref,
      this.clock.now(),
    );
    if (claimed) return;

    // Nothing matched: reload to say why. A concurrent claim that won is visible here.
    const file = await this.getOwnedFile(ownerId, fileId, tx);
    assertReady(file.status, "attached");
    if (file.purpose !== purpose) {
      throw new AppException(FilesErrors.FILE_PURPOSE_MISMATCH, {
        detail: `The file was uploaded as ${file.purpose}, not ${purpose}.`,
      });
    }
    throw new AppException(FilesErrors.FILE_ALREADY_ATTACHED);
  }

  /**
   * Deletes a file the caller's record no longer uses. Call it inside the transaction that
   * clears or replaces the `file_id`. Releasing a deleted file is a no-op.
   */
  async release(tx: Transaction, { ownerId, fileId }: ReleaseFileArgs): Promise<void> {
    const deleted = await this.filesRepository.markDeletedForOwner(
      tx,
      ownerId,
      fileId,
      allowedFrom("delete"),
      this.clock.now(),
    );
    if (deleted) {
      this.logger.log(`File ${fileId} of owner ${ownerId} released`);
      return;
    }

    const file = await this.getOwnedFile(ownerId, fileId, tx);
    if (file.status === "deleted") return;
    assertTransition(file.status, "delete");
  }

  /** Soft-deletes an unattached file. Attached files are removed through their owning record. */
  async deleteFile(ownerId: string, fileId: string): Promise<void> {
    const deleted = await this.filesRepository.markDeletedForOwner(
      this.db,
      ownerId,
      fileId,
      allowedFrom("delete"),
      this.clock.now(),
      { unattachedOnly: true },
    );
    if (deleted) {
      this.logger.log(`File ${fileId} of owner ${ownerId} deleted`);
      return;
    }

    const file = await this.getOwnedFile(ownerId, fileId);
    if (file.status === "deleted") return;
    if (file.status === "ready" && file.attachedToId) {
      throw new AppException(FilesErrors.FILE_ATTACHED);
    }
    assertTransition(file.status, "delete");
  }

  private async getOwnedFile(
    ownerId: string,
    fileId: string,
    tx: DbExecutor = this.db,
  ): Promise<FileRow> {
    const file = await this.filesRepository.findByIdForOwner(ownerId, fileId, tx);
    if (!file) throw new AppException(PlatformErrors.NOT_FOUND, { detail: "File not found." });
    return file;
  }

  private async statStagedUpload(key: string): Promise<StorageFile> {
    try {
      return await this.privateDisk.stat(key);
    } catch (error) {
      if (error instanceof StorageFileNotFoundError) {
        throw new AppException(FilesErrors.FILE_UPLOAD_MISSING, { cause: error });
      }
      throw error;
    }
  }

  /** Rejects the row before deleting its object, so the row never points at a missing one. */
  private async rejectMismatchedUpload(fileId: string, stagedKey: string): Promise<void> {
    const rejected = await this.filesRepository.updateStatus(this.db, fileId, ["pending"], {
      status: "rejected",
      rejectionReason: "upload_mismatch",
      stagingKey: null,
    });
    if (!rejected) return;

    this.logger.log(`File ${fileId} of owner ${rejected.ownerId} rejected: upload_mismatch`);
    await this.privateDisk.delete(stagedKey).catch((error: unknown) => {
      // The staging lifecycle rule removes it within a day.
      this.logger.warn(`Could not delete the staging object of file ${fileId}: ${String(error)}`);
    });
  }
}

const requireStagingKey = (file: FileRow): string => {
  if (!file.stagingKey) throw new Error(`Pending file ${file.id} has no staging key`);
  return file.stagingKey;
};

const SIGNED_ENTITY_HEADERS = new Set(["content-type", "content-length"]);

const uploadHeaders = (
  signed: Record<string, string>,
  contentType: string,
  sizeBytes: number,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(signed).filter(([name]) => !SIGNED_ENTITY_HEADERS.has(name.toLowerCase())),
  ),
  "Content-Type": contentType,
  "Content-Length": String(sizeBytes),
});
