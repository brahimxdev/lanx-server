import { AppException } from "@/core/errors/index.js";
import { FilesErrors } from "../files.errors.js";

export const FILE_STATUSES = [
  "pending",
  "processing",
  "ready",
  "rejected",
  "expired",
  "deleted",
] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

export const FILE_REJECTION_REASONS = [
  "upload_mismatch",
  "type_not_allowed",
  "type_mismatch",
  "image_too_large",
  "pdf_encrypted",
  "corrupt",
  "processing_failed",
] as const;
export type FileRejectionReason = (typeof FILE_REJECTION_REASONS)[number];

export const isUploadCompleted = (status: FileStatus): boolean =>
  status === "processing" || status === "ready";

export type FileAction =
  "complete" | "expire" | "reject" | "mark_ready" | "claim" | "delete" | "purge";

// Creating an upload intent and storing a system file insert a row; they're not transitions.

const TRANSITIONS: Readonly<Record<FileAction, { from: readonly FileStatus[]; to: FileStatus }>> = {
  complete: { from: ["pending"], to: "processing" },
  expire: { from: ["pending"], to: "expired" },
  reject: { from: ["pending", "processing"], to: "rejected" },
  mark_ready: { from: ["processing"], to: "ready" },
  claim: { from: ["ready"], to: "ready" },
  delete: { from: ["ready"], to: "deleted" },
  purge: { from: ["deleted"], to: "deleted" },
};

const ACTION_LABELS: Readonly<Record<FileAction, string>> = {
  complete: "completed",
  expire: "expired",
  reject: "rejected",
  mark_ready: "marked ready",
  claim: "attached",
  delete: "deleted",
  purge: "purged",
};

export const allowedFrom = (action: FileAction): readonly FileStatus[] => TRANSITIONS[action].from;

export const canTransition = (from: FileStatus, action: FileAction): boolean =>
  TRANSITIONS[action].from.includes(from);

const IN_FLIGHT_STATUSES: readonly FileStatus[] = ["pending", "processing"];

export interface ServableFile {
  id: string;
  status: FileStatus;
  storageKey: string | null;
}

// Nothing is served, attached or embedded before the worker has verified it.
export const assertReady = (status: FileStatus, use: "served" | "attached"): void => {
  if (status === "ready") return;
  throw new AppException(
    FilesErrors.FILE_NOT_READY,
    IN_FLIGHT_STATUSES.includes(status) ? {} : { detail: `A ${status} file can't be ${use}.` },
  );
};

export const readyStorageKey = (file: ServableFile): string => {
  assertReady(file.status, "served");
  if (!file.storageKey) throw new Error(`Ready file ${file.id} has no storage key`);
  return file.storageKey;
};

export const assertTransition = (from: FileStatus, action: FileAction): FileStatus => {
  if (!canTransition(from, action)) {
    throw new AppException(FilesErrors.FILE_INVALID_STATE, {
      detail: `A ${from} file can't be ${ACTION_LABELS[action]}.`,
    });
  }
  return TRANSITIONS[action].to;
};
