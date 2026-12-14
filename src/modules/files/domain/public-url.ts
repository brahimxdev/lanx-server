import { type FileVisibility, publicUrl } from "@/core/storage/index.js";
import type { FileStatus } from "./file-status.js";

export interface PublicUrlFile {
  visibility: FileVisibility;
  status: FileStatus;
  storageKey: string | null;
}

export const publicUrlOf = (file: PublicUrlFile, baseUrl: string): string | null => {
  if (file.visibility !== "public" || file.status !== "ready" || !file.storageKey) return null;
  return publicUrl(baseUrl, file.storageKey);
};
