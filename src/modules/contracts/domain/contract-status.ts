import { AppException } from "@/core/errors/index.js";
import { ContractsErrors } from "../contracts.errors.js";

export const CONTRACT_STATUSES = ["draft", "sent", "signed", "void"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export type ContractAction = "edit" | "delete" | "send" | "view" | "sign" | "revise" | "void";

const TRANSITIONS: Readonly<
  Record<ContractAction, { from: readonly ContractStatus[]; to: ContractStatus | null }>
> = {
  edit: { from: ["draft"], to: "draft" },
  delete: { from: ["draft"], to: null },
  send: { from: ["draft"], to: "sent" },
  view: { from: ["sent"], to: "sent" },
  sign: { from: ["sent"], to: "signed" },
  revise: { from: ["sent"], to: "draft" },
  void: { from: ["draft", "sent"], to: "void" },
};

const ACTION_LABELS: Readonly<Record<ContractAction, string>> = {
  edit: "edited",
  delete: "deleted",
  send: "sent",
  view: "viewed",
  sign: "signed",
  revise: "revised",
  void: "voided",
};

export const allowedFrom = (action: ContractAction): readonly ContractStatus[] =>
  TRANSITIONS[action].from;

export const canTransition = (from: ContractStatus, action: ContractAction): boolean =>
  TRANSITIONS[action].from.includes(from);

export const targetOf = (action: ContractAction): ContractStatus | null => TRANSITIONS[action].to;

export const assertTransition = (
  from: ContractStatus,
  action: ContractAction,
): ContractStatus | null => {
  if (!canTransition(from, action)) {
    throw new AppException(ContractsErrors.CONTRACT_INVALID_STATE, {
      detail: `A ${from} contract can't be ${ACTION_LABELS[action]}.`,
    });
  }
  return TRANSITIONS[action].to;
};
