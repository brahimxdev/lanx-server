import type { MilestoneInput } from "@/core/billing/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { FieldError } from "@/core/http/index.js";
import { ProjectsErrors } from "../projects.errors.js";
import type { MilestoneRow } from "../projects.tables.js";
import { type MilestoneItem, toMilestoneItems } from "./milestone-schedule.js";

export type ScheduleMilestoneInput = MilestoneInput & { id?: string | undefined };

export type MilestoneUpdate = MilestoneItem & { id: string };

export interface ScheduleDiff {
  remove: string[];
  update: MilestoneUpdate[];
  insert: MilestoneItem[];
  repositions: boolean;
}

const LOCKED_FIELDS = ["title", "description", "amount", "dueOn", "invoiceTrigger"] as const;

const contentDiffers = (row: MilestoneRow, item: MilestoneItem): boolean =>
  LOCKED_FIELDS.some((field) => row[field] !== item[field]);

const assertKnownIds = (
  currentIds: ReadonlySet<string>,
  next: readonly ScheduleMilestoneInput[],
): void => {
  const seen = new Set<string>();
  const errors: FieldError[] = [];
  for (const [i, { id }] of next.entries()) {
    if (id === undefined) continue;
    const path = `schedule.milestones.${i}.id`;
    if (!currentIds.has(id)) errors.push({ path, message: "Not a milestone of this project" });
    else if (seen.has(id)) errors.push({ path, message: "Used more than once" });
    seen.add(id);
  }
  if (errors.length > 0) {
    throw new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });
  }
};

export const diffSchedule = (
  current: readonly MilestoneRow[],
  next: readonly ScheduleMilestoneInput[],
): ScheduleDiff => {
  assertKnownIds(new Set(current.map((row) => row.id)), next);

  const kept = new Map<string, MilestoneItem>();
  const insert: MilestoneItem[] = [];
  for (const [i, item] of toMilestoneItems(next).entries()) {
    const id = next[i]?.id;
    if (id === undefined) insert.push(item);
    else kept.set(id, item);
  }

  const remove: string[] = [];
  const keptUpdates: MilestoneUpdate[] = [];
  const changed = new Set<string>();
  let repositions = false;
  for (const row of current) {
    const item = kept.get(row.id);
    const differs = item === undefined || contentDiffers(row, item);
    if (row.status === "completed" && differs) {
      throw new AppException(ProjectsErrors.PROJECT_MILESTONE_LOCKED);
    }
    if (item === undefined) {
      remove.push(row.id);
      continue;
    }
    if (differs) changed.add(row.id);
    if (row.position !== item.position) repositions = true;
    keptUpdates.push({ id: row.id, ...item });
  }

  return {
    remove,
    // The shift before a reorder moves every kept row, so each one needs its position written back.
    update: repositions ? keptUpdates : keptUpdates.filter(({ id }) => changed.has(id)),
    insert,
    repositions,
  };
};
