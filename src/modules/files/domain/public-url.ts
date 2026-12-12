import { type FileVisibility, publicUrl } from "@/core/storage/index.js";
import type { FileStatus } from "./file-status.js";

/** The parts of a file row that decide whether it has a public URL. */
export interface PublicUrlFile {
  visibility: FileVisibility;
  status: FileStatus;
  storageKey: string | null;
}

/** The CDN URL of a public file once it's `ready`; `null` for anything else. */
export const publicUrlOf = (file: PublicUrlFile, baseUrl: string): string | null => {
  if (file.visibility !== "public" || file.status !== "ready" || !file.storageKey) return null;
  return publicUrl(baseUrl, file.storageKey);
};
