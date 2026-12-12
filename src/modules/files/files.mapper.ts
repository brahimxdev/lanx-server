import { Inject, Injectable } from "@nestjs/common";
import { storageConfig, type StorageConfig } from "@/config/index.js";
import { publicUrlOf } from "./domain/public-url.js";
import type { CreatedUpload, SignedDownload } from "./files.service.js";
import type { CreateUploadResponse, DownloadUrlResponse, FileResponse } from "./files.schemas.js";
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
      url: publicUrlOf(row, this.storage.buckets.public.baseUrl),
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

  toDownloadUrlResponse({ url, expiresAt }: SignedDownload): DownloadUrlResponse {
    return { url, expiresAt: expiresAt.toISOString() };
  }
}
