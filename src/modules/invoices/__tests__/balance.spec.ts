import { describe, expect, it } from "vitest";
import { balanceFor } from "../domain/balance.js";

const PAID_AT = new Date("2026-12-30T12:00:00.000Z");
const TOTAL = 204250;

describe("balanceFor", () => {
  describe.each(["open", "paid"] as const)("from %s", (status) => {
    it.each([
      ["nothing", 0, null],
      ["one unit short", TOTAL - 1, PAID_AT],
    ])("stays due with %s received", (_label, received, paidAt) => {
      expect(balanceFor({ status, total: TOTAL, received, paidAt })).toEqual({
        status: "open",
        amountPaid: received,
        amountDue: TOTAL - received,
        paidAt: null,
      });
    });

    it.each([
      ["the exact total", TOTAL],
      ["more than the total", TOTAL + 50000],
    ])("is paid with %s received", (_label, received) => {
      expect(balanceFor({ status, total: TOTAL, received, paidAt: PAID_AT })).toEqual({
        status: "paid",
        amountPaid: TOTAL,
        amountDue: 0,
        paidAt: PAID_AT,
      });
    });
  });

  it.each([0, 50000, TOTAL])("leaves %i unapplied on a void invoice", (received) => {
    expect(balanceFor({ status: "void", total: TOTAL, received, paidAt: PAID_AT })).toEqual({
      status: "void",
      amountPaid: 0,
      amountDue: TOTAL,
      paidAt: null,
    });
  });

  it("refuses a draft", () => {
    expect(() =>
      balanceFor({ status: "draft", total: TOTAL, received: 0, paidAt: null }),
    ).toThrowError(expect.objectContaining({ code: "INVOICE_INVALID_STATE", status: 409 }));
  });

  it("throws when the total is covered without a date", () => {
    expect(() =>
      balanceFor({ status: "open", total: TOTAL, received: TOTAL, paidAt: null }),
    ).toThrow("needs the date");
  });
});
