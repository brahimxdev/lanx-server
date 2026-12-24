import { AppException } from "@/core/errors/index.js";
import { ProjectsErrors } from "../projects.errors.js";

export const PROJECT_STATUSES = ["active", "completed", "archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export type ProjectAction = "edit" | "delete" | "complete" | "reopen" | "archive" | "restore";

const TRANSITIONS: Readonly<
  Record<ProjectAction, { from: readonly ProjectStatus[]; to: ProjectStatus | null }>
> = {
  edit: { from: ["active"], to: "active" },
  delete: { from: ["active"], to: null },
  complete: { from: ["active"], to: "completed" },
  reopen: { from: ["completed"], to: "active" },
  archive: { from: ["active", "completed"], to: "archived" },
  // A project completed before it was archived goes back to completed: see restoreTarget.
  restore: { from: ["archived"], to: "active" },
};

const ACTION_LABELS: Readonly<Record<ProjectAction, string>> = {
  edit: "edited",
  delete: "deleted",
  complete: "completed",
  reopen: "reopened",
  archive: "archived",
  restore: "restored",
};

export const allowedFrom = (action: ProjectAction): readonly ProjectStatus[] =>
  TRANSITIONS[action].from;

export const canTransition = (from: ProjectStatus, action: ProjectAction): boolean =>
  TRANSITIONS[action].from.includes(from);

export const targetOf = (action: ProjectAction): ProjectStatus | null => TRANSITIONS[action].to;

export const restoreTarget = (completedAt: Date | null): ProjectStatus =>
  completedAt ? "completed" : "active";

export const assertTransition = (
  from: ProjectStatus,
  action: ProjectAction,
): ProjectStatus | null => {
  if (!canTransition(from, action)) {
    throw new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
      detail: `${from === "completed" ? "A" : "An"} ${from} project can't be ${ACTION_LABELS[action]}.`,
    });
  }
  return TRANSITIONS[action].to;
};
