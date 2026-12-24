export const MILESTONE_STATUSES = ["pending", "completed"] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export type MilestoneAction = "complete" | "reopen";

const TRANSITIONS: Readonly<
  Record<MilestoneAction, { from: readonly MilestoneStatus[]; to: MilestoneStatus }>
> = {
  complete: { from: ["pending"], to: "completed" },
  reopen: { from: ["completed"], to: "pending" },
};

export const allowedFrom = (action: MilestoneAction): readonly MilestoneStatus[] =>
  TRANSITIONS[action].from;

export const canTransition = (from: MilestoneStatus, action: MilestoneAction): boolean =>
  TRANSITIONS[action].from.includes(from);

export const targetOf = (action: MilestoneAction): MilestoneStatus => TRANSITIONS[action].to;
