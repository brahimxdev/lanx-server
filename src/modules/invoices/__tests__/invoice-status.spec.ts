import { describe, expect, it } from "vitest";
import { AppException } from "@/core/errors/index.js";
import {
  allowedFrom,
  assertTransition,
  canTransition,
  INVOICE_STATUSES,
  type InvoiceAction,
  type InvoiceStatus,
} from "../domain/invoice-status.js";

const ACTIONS: readonly InvoiceAction[] = [
  "edit",
  "delete",
  "send",
  "void",
  "record_payment",
  "remove_payment",
];

const ALLOWED: ReadonlyArray<[InvoiceStatus, InvoiceAction]> = [
  ["draft", "edit"],
  ["draft", "delete"],
  ["draft", "send"],
  ["open", "void"],
  ["open", "record_payment"],
  ["open", "remove_payment"],
  ["paid", "remove_payment"],
];

const isAllowed = (from: InvoiceStatus, action: InvoiceAction) =>
  ALLOWED.some(([f, a]) => f === from && a === action);

const DISALLOWED = INVOICE_STATUSES.flatMap((from) =>
  ACTIONS.filter((action) => !isAllowed(from, action)).map((action) => [from, action] as const),
);

describe("invoice status", () => {
  it.each(ALLOWED)("allows %s --%s-->", (from, action) => {
    expect(canTransition(from, action)).toBe(true);
    expect(() => assertTransition(from, action)).not.toThrow();
  });

  it.each(DISALLOWED)("rejects %s --%s--> with 409 INVOICE_INVALID_STATE", (from, action) => {
    expect(canTransition(from, action)).toBe(false);
    let err: unknown;
    try {
      assertTransition(from, action);
    } catch (error) {
      err = error;
    }
    expect(err).toBeInstanceOf(AppException);
    expect(err).toMatchObject({ code: "INVOICE_INVALID_STATE", status: 409 });
  });

  it("covers every status and action pair", () => {
    expect(ALLOWED.length + DISALLOWED.length).toBe(INVOICE_STATUSES.length * ACTIONS.length);
  });

  it("void is final", () => {
    expect(ACTIONS.filter((action) => canTransition("void", action))).toEqual([]);
  });

  it("exposes the from lists", () => {
    expect(allowedFrom("send")).toEqual(["draft"]);
    expect(allowedFrom("record_payment")).toEqual(["open"]);
    expect(allowedFrom("remove_payment")).toEqual(["open", "paid"]);
  });
});
