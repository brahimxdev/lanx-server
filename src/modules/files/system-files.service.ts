import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { StorageDisk } from "@nestjs/storage";
import type { Database } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  getPurpose,
  InjectPrivateDisk,
  InjectPublicDisk,
  privateKey,
  type SystemPurpose,
} from "@/core/storage/index.js";
import { Clock } from "@/core/time/index.js";
import { cleanOriginalName } from "./domain/file-names.js";
import { allowedFrom, readyStorageKey } from "./domain/file-status.js";
import { FilesRepository } from "./files.repository.js";

/** A file the worker generated itself (an invoice or contract PDF). */
export interface StoreSystemFileArgs {
  ownerId: string;
  purpose: SystemPurpose;
  body: Buffer;
  contentType: "application/pdf";
  fileName: string;
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/**
 * Worker only: what other modules' worker code uses to store generated files and read stored
 * ones. It needs the public disk, which the api doesn't load.
 */
@Injectable()
export class SystemFilesService {
  private readonly logger = new Logger(SystemFilesService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly filesRepository: FilesRepository,
    @InjectPrivateDisk() private readonly privateDisk: StorageDisk,
    @InjectPublicDisk() private readonly publicDisk: StorageDisk,
    private readonly clock: Clock,
  ) {}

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

    const ready = await this.filesRepository.updateStatus(
      this.db,
      file.id,
      allowedFrom("mark_ready"),
      {
        status: "ready",
        storageKey,
        contentType,
        sizeBytes: body.length,
        checksumSha256: sha256(body),
        readyAt: this.clock.now(),
      },
    );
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
}
