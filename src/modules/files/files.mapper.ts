import { Inject, Injectable } from "@nestjs/common";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { publicUrl } from "@/core/storage/index.js";
import type { CreatedUpload } from "./files.service.js";
import type { CreateUploadResponse, FileResponse } from "./files.schemas.js";
import type { FileRow } from "./files.tables.js";

@Injectable()
export class FilesMapper {
  constructor(@Inject(storageConfig.KEY) private readonly storage: StorageConfig) {}

  toFileResponse(row: FileRow): FileResponse {
    return {
      id: row.id,
      purpose: row.purpose,
      status: row.status,
      originalName: row.originalName,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      width: row.width,
      height: row.height,
      url: this.publicUrlFor(row),
      rejectionReason: row.rejectionReason,
      createdAt: row.createdAt.toISOString(),
      readyAt: row.readyAt?.toISOString() ?? null,
    };
  }

  toCreateUploadResponse({ file, upload }: CreatedUpload): CreateUploadResponse {
    return {
      file: this.toFileResponse(file),
      upload: {
        method: upload.method,
        url: upload.url,
        headers: upload.headers,
        expiresAt: upload.expiresAt.toISOString(),
      },
    };
  }

  private publicUrlFor(row: FileRow): string | null {
    if (row.visibility !== "public" || row.status !== "ready" || !row.storageKey) return null;
    return publicUrl(this.storage.buckets.public.baseUrl, row.storageKey);
  }
}
