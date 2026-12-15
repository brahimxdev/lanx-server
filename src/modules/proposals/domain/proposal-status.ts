import { AppException } from "@/core/errors/index.js";
import { ProposalsErrors } from "../proposals.errors.js";

export const PROPOSAL_STATUSES = ["draft", "sent", "accepted", "declined", "expired"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type ProposalAction =
  "edit" | "delete" | "send" | "accept" | "decline" | "expire" | "revise" | "view";

const TRANSITIONS: Readonly<
  Record<ProposalAction, { from: readonly ProposalStatus[]; to: ProposalStatus | null }>
> = {
  edit: { from: ["draft"], to: "draft" },
  delete: { from: ["draft"], to: null },
  send: { from: ["draft"], to: "sent" },
  accept: { from: ["sent"], to: "accepted" },
  decline: { from: ["sent"], to: "declined" },
  expire: { from: ["sent"], to: "expired" },
  revise: { from: ["sent", "declined", "expired"], to: "draft" },
  view: { from: ["sent"], to: "sent" },
};

const ACTION_LABELS: Readonly<Record<ProposalAction, string>> = {
  edit: "edited",
  delete: "deleted",
  send: "sent",
  accept: "accepted",
  decline: "declined",
  expire: "expired",
  revise: "revised",
  view: "viewed",
};

export const allowedFrom = (action: ProposalAction): readonly ProposalStatus[] =>
  TRANSITIONS[action].from;

export const canTransition = (from: ProposalStatus, action: ProposalAction): boolean =>
  TRANSITIONS[action].from.includes(from);

export const targetOf = (action: ProposalAction): ProposalStatus | null => TRANSITIONS[action].to;

export const assertTransition = (
  from: ProposalStatus,
  action: ProposalAction,
): ProposalStatus | null => {
  if (!canTransition(from, action)) {
    throw new AppException(ProposalsErrors.PROPOSAL_INVALID_STATE, {
      detail: `${/^[aeiou]/.test(from) ? "An" : "A"} ${from} proposal can't be ${ACTION_LABELS[action]}.`,
    });
  }
  return TRANSITIONS[action].to;
};
