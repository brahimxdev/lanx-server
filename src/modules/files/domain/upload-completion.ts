import { normalizeContentType } from "@/core/storage/index.js";

export const UPLOAD_GRACE_MS = 60 * 60 * 1000;

export interface DeclaredUpload {
  declaredSizeBytes: number;
  declaredContentType: string;
}

export interface StoredUpload {
  size: number;
  contentType: string;
}

export const isUploadWindowClosed = (uploadExpiresAt: Date | null, now: Date): boolean =>
  uploadExpiresAt !== null && now.getTime() > uploadExpiresAt.getTime() + UPLOAD_GRACE_MS;

export const matchesDeclaredUpload = (declared: DeclaredUpload, stored: StoredUpload): boolean =>
  stored.size === declared.declaredSizeBytes &&
  normalizeContentType(stored.contentType) === declared.declaredContentType;
