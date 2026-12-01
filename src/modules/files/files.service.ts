import { Inject, Injectable } from "@nestjs/common";
import {
  Storage,
  StorageFileNotFoundError,
  type StorageDisk,
  type StorageSignedUpload,
} from "@nestjs/storage";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { AppException } from "@/core/errors/index.js";
import { FilesErrors } from "./files.errors.js";
import type { CompleteUploadDto, CreateUploadDto } from "./files.schemas.js";
import { fileKinds, type FileKind } from "./domain/file-kinds.js";
import {
  checkUpload,
  incomingKey,
  isIncomingKeyOf,
  promotedKey,
  SNIFF_BYTES,
  verifyContent,
} from "./domain/file-policy.js";

export interface UploadTicket extends StorageSignedUpload {
  key: string;
}

export interface StoredFile {
  kind: FileKind;
  key: string;
  contentType: string;
  size: number;
  url: string;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly storage: Storage,
    @Inject(storageConfig.KEY) private readonly config: StorageConfig,
  ) {}

  async createUpload({ kind, contentType, size }: CreateUploadDto): Promise<UploadTicket> {
    const policy = fileKinds[kind];
    const extension = checkUpload(policy, { contentType, size });
    const key = incomingKey(policy, extension, this.config.incomingPrefix);

    const upload = await this.diskFor(kind).signedUpload(key, {
      contentType,
      contentLength: size,
      expiresIn: this.config.uploadUrlExpiresIn,
    });
    return { key, ...upload };
  }

  async completeUpload({ kind, key }: CompleteUploadDto): Promise<StoredFile> {
    const policy = fileKinds[kind];
    const { incomingPrefix } = this.config;
    if (!isIncomingKeyOf(policy, key, incomingPrefix)) throw new AppException(FilesErrors.FILE_UPLOAD_NOT_FOUND);

    const disk = this.diskFor(kind);
    const file = await disk.stat(key).catch(rethrowAsUploadNotFound);

    try {
      verifyContent(policy, file, await readHead(disk, key));
    } catch (err) {
      await disk.delete(key);
      throw err;
    }

    const stored = await disk.move(key, promotedKey(key, incomingPrefix));
    return {
      kind,
      key: stored.key,
      contentType: stored.contentType,
      size: stored.size,
      url: await this.url(kind, stored.key),
    };
  }

  async url(kind: FileKind, key: string): Promise<string> {
    const disk = this.diskFor(kind);
    return fileKinds[kind].disk === "public"
      ? disk.url(key)
      : disk.signedUrl(key, { expiresIn: this.config.downloadUrlExpiresIn });
  }

  async remove(kind: FileKind, key: string): Promise<void> {
    await this.diskFor(kind).delete(key);
  }

  private diskFor(kind: FileKind): StorageDisk {
    return this.storage.disk(fileKinds[kind].disk);
  }
}

const readHead = async (disk: StorageDisk, key: string): Promise<Buffer> => {
  const { body } = await disk.get(key, { range: { start: 0, end: SNIFF_BYTES - 1 } });
  return Buffer.concat(await body.toArray());
};

const rethrowAsUploadNotFound = (err: unknown): never => {
  if (err instanceof StorageFileNotFoundError) {
    throw new AppException(FilesErrors.FILE_UPLOAD_NOT_FOUND, { cause: err });
  }
  throw err;
};
