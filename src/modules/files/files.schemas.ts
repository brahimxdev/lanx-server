import { z } from "zod";
import { filePurposeSchema } from "@/core/storage/index.js";
import { FILE_REJECTION_REASONS, FILE_STATUSES } from "./domain/file-status.js";
import { MAX_ORIGINAL_NAME_LENGTH } from "./domain/file-names.js";

export const createUploadRequestSchema = z.strictObject({
  purpose: filePurposeSchema,
  fileName: z.string().min(1).max(MAX_ORIGINAL_NAME_LENGTH),
  contentType: z.string().max(100),
  sizeBytes: z.number().int().positive(),
});
export type CreateUploadRequest = z.infer<typeof createUploadRequestSchema>;

export const fileResponseSchema = z.object({
  id: z.uuid(),
  purpose: filePurposeSchema,
  status: z.enum(FILE_STATUSES),
  originalName: z.string(),
  contentType: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  url: z.url().nullable(),
  rejectionReason: z.enum(FILE_REJECTION_REASONS).nullable(),
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
});
export type FileResponse = z.infer<typeof fileResponseSchema>;

export const signedUploadResponseSchema = z.object({
  method: z.literal("PUT"),
  url: z.url(),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.iso.datetime(),
});

export const createUploadResponseSchema = z.object({
  file: fileResponseSchema,
  upload: signedUploadResponseSchema,
});
export type CreateUploadResponse = z.infer<typeof createUploadResponseSchema>;

export const downloadDispositionSchema = z.enum(["inline", "attachment"]);
export type DownloadDisposition = z.infer<typeof downloadDispositionSchema>;

export const downloadUrlRequestSchema = z.strictObject({
  disposition: downloadDispositionSchema.default("inline"),
});
export type DownloadUrlRequest = z.infer<typeof downloadUrlRequestSchema>;

export const downloadUrlResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type DownloadUrlResponse = z.infer<typeof downloadUrlResponseSchema>;
