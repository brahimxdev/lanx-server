export const DISPUTE_STATUSES = [
  "needs_response",
  "under_review",
  "won",
  "lost",
  "closed",
  "prevented",
] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

const LOST_STATUSES: readonly DisputeStatus[] = ["lost", "prevented"];

export const countsAsLost = (status: DisputeStatus): boolean => LOST_STATUSES.includes(status);
