import { z } from "zod";
import { FILE_KINDS } from "./domain/file-kinds.js";

const kind = z.enum(FILE_KINDS);

export const createUploadSchema = z.object({
  kind,
  contentType: z.string().trim().toLowerCase().min(1),
  size: z.number().int().positive(),
});

export type CreateUploadDto = z.infer<typeof createUploadSchema>;

export const completeUploadSchema = z.object({
  kind,
  key: z.string().trim().min(1).max(1024),
});

export type CompleteUploadDto = z.infer<typeof completeUploadSchema>;
