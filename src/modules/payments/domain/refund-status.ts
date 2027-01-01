export const REFUND_STATUSES = ["processing", "succeeded", "failed"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

const NEXT: Readonly<Record<RefundStatus, readonly RefundStatus[]>> = {
  processing: ["succeeded", "failed"],
  succeeded: [],
  failed: [],
};

export const canTransition = (from: RefundStatus, to: RefundStatus): boolean =>
  NEXT[from].includes(to);

export const isFinal = (status: RefundStatus): boolean => NEXT[status].length === 0;
