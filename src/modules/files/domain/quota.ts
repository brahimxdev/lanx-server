import type { FileStatus } from "./file-status.js";

export const QUOTA_STATUSES = [
  "pending",
  "processing",
  "ready",
] as const satisfies readonly FileStatus[];

export interface QuotaInput {
  status: FileStatus;
  declaredSizeBytes: number;
  sizeBytes: number | null;
}

export const quotaBytes = ({ status, declaredSizeBytes, sizeBytes }: QuotaInput): number => {
  if (!(QUOTA_STATUSES as readonly FileStatus[]).includes(status)) return 0;
  return status === "ready" ? (sizeBytes ?? declaredSizeBytes) : declaredSizeBytes;
};
