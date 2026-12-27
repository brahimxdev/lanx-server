import { AppException } from "@/core/errors/index.js";
import { InvoicesErrors } from "../invoices.errors.js";

export const INVOICE_STATUSES = ["draft", "open", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_LINE_KINDS = ["milestone", "custom"] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];

export type InvoiceAction =
  "edit" | "delete" | "send" | "void" | "record_payment" | "remove_payment";

// No targets: after a payment is recorded or removed, the balance decides the status.
const TRANSITIONS: Readonly<Record<InvoiceAction, readonly InvoiceStatus[]>> = {
  edit: ["draft"],
  delete: ["draft"],
  send: ["draft"],
  void: ["open"],
  record_payment: ["open"],
  remove_payment: ["open", "paid"],
};

const REFUSALS: Readonly<Record<InvoiceAction, string>> = {
  edit: "can't be edited",
  delete: "can't be deleted",
  send: "can't be sent",
  void: "can't be voided",
  record_payment: "can't take a payment",
  remove_payment: "can't have a payment removed",
};

export const allowedFrom = (action: InvoiceAction): readonly InvoiceStatus[] => TRANSITIONS[action];

export const canTransition = (from: InvoiceStatus, action: InvoiceAction): boolean =>
  TRANSITIONS[action].includes(from);

export const assertTransition = (from: InvoiceStatus, action: InvoiceAction): void => {
  if (!canTransition(from, action)) {
    throw new AppException(InvoicesErrors.INVOICE_INVALID_STATE, {
      detail: `${from === "open" ? "An" : "A"} ${from} invoice ${REFUSALS[action]}.`,
    });
  }
};
