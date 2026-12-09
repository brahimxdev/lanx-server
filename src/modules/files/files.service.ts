import { Inject, Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { StorageDisk, type StorageSignedUpload } from "@nestjs/storage";
import {
  filesConfig,
  type FilesConfig,
  storageConfig,
  type StorageConfig,
} from "@/config/index.js";
import type { Database } from "@/core/database/database.types.js";
import { AppException } from "@/core/errors/index.js";
import {
  getPurpose,
  InjectPrivateDisk,
  isAllowedDeclaredType,
  isUploadable,
  normalizeContentType,
  stagingKey,
} from "@/core/storage/index.js";
import { Clock } from "@/core/time/index.js";
import { cleanOriginalName } from "./domain/file-names.js";
import { FilesErrors } from "./files.errors.js";
import { FilesRepository } from "./files.repository.js";
import type { CreateUploadRequest } from "./files.schemas.js";
import type { FileRow } from "./files.tables.js";

export interface CreatedUpload {
  file: FileRow;
  upload: StorageSignedUpload;
}

/** The files module's use cases, and the API other modules call (TRD §14). */
@Injectable()
export class FilesService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly repository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    private readonly clock: Clock,
    @Inject(storageConfig.KEY) private readonly storage: StorageConfig,
    @Inject(filesConfig.KEY) private readonly config: FilesConfig,
  ) {}

  /**
   * Records a `pending` upload and returns a presigned PUT to its staging key, bound to the
   * declared content type and length (TRD §6 `POST /v1/files/uploads`).
   */
  async createUpload(ownerId: string, input: CreateUploadRequest): Promise<CreatedUpload> {
    const { purpose, sizeBytes } = input;
    if (!isUploadable(purpose)) throw new AppException(FilesErrors.FILE_PURPOSE_NOT_UPLOADABLE);

    const policy = getPurpose(purpose);
    const contentType = normalizeContentType(input.contentType);
    if (!isAllowedDeclaredType(purpose, contentType)) {
      throw new AppException(FilesErrors.FILE_TYPE_NOT_ALLOWED);
    }
    if (sizeBytes > policy.maxBytes) throw new AppException(FilesErrors.FILE_TOO_LARGE);

    const uploadExpiresAt = new Date(
      this.clock.now().getTime() + this.storage.uploadUrlTtlSeconds * 1000,
    );

    const { file, key } = await this.db.transaction(async (tx) => {
      await this.repository.lockOwnerUploads(tx, ownerId);

      const pendingCount = await this.repository.countPendingForOwner(ownerId, tx);
      if (pendingCount >= this.config.maxPendingUploads) {
        throw new AppException(FilesErrors.FILE_TOO_MANY_PENDING);
      }
      const usedBytes = await this.repository.sumQuotaBytesForOwner(ownerId, tx);
      if (usedBytes + sizeBytes > this.config.ownerQuotaBytes) {
        throw new AppException(FilesErrors.FILE_QUOTA_EXCEEDED);
      }

      const id = await this.repository.newId(tx);
      const key = stagingKey(ownerId, id);
      const row = await this.repository.insertPending(tx, {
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

    // Signed only once the row is committed: a row without an object gets expired by the
    // maintenance job, while an object without a row could never be found.
    const upload = await this.privateDisk.signedUpload(key, {
      contentType,
      contentLength: sizeBytes,
      expiresIn: this.storage.uploadUrlExpiresIn,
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
}

const SIGNED_ENTITY_HEADERS = new Set(["content-type", "content-length"]);

/**
 * The headers the client must send with the PUT: whatever the disk signed, with the
 * signed type and length spelled out in canonical case (TRD §6 response).
 */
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
