import { AppException } from "@/core/errors/index.js";
import { InvoicesErrors } from "../invoices.errors.js";

export const INVOICE_STATUSES = ["draft", "open", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_LINE_KINDS = ["milestone", "custom"] as const;
export type InvoiceLineKind = (typeof INVOICE_LINE_KINDS)[number];

export type InvoiceAction = "edit" | "delete" | "send" | "void" | "record_payment" | "settle";

// No targets: after a payment changes, the balance decides the status (balance.ts).
const TRANSITIONS: Readonly<Record<InvoiceAction, readonly InvoiceStatus[]>> = {
  edit: ["draft"],
  delete: ["draft"],
  send: ["draft"],
  void: ["open"],
  record_payment: ["open"],
  settle: ["open", "paid"],
};

const REFUSALS: Readonly<Record<InvoiceAction, string>> = {
  edit: "can't be edited",
  delete: "can't be deleted",
  send: "can't be sent",
  void: "can't be voided",
  record_payment: "can't take a payment",
  settle: "can't have its balance changed",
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
