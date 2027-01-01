import { describe, expect, it } from "vitest";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import {
  toPaymentListResponse,
  toPaymentResponse,
  toRecordPaymentResponse,
} from "../payments.mapper.js";
import { paymentResponseSchema, recordPaymentResponseSchema } from "../payments.schemas.js";
import type { PaymentRow } from "../payments.tables.js";

const payment: PaymentRow = {
  id: "0193b3f4-0000-7000-8000-000000000001",
  ownerId: "0193b3f4-0000-7000-8000-000000000002",
  invoiceId: "0193b3f4-0000-7000-8000-000000000003",
  provider: "manual",
  method: "bank_transfer",
  amount: 20000,
  currency: "USD",
  paidAt: new Date("2027-01-03T00:00:00.000Z"),
  reference: "TRF-8841",
  note: null,
  providerChargeId: null,
  checkoutId: null,
  refundedAmount: 0,
  lostAmount: 0,
  providerUpdatedAt: null,
  createdAt: new Date("2027-01-03T10:00:00.000Z"),
  updatedAt: new Date("2027-01-03T10:00:00.000Z"),
};
const response = {
  id: payment.id,
  invoiceId: payment.invoiceId,
  provider: "manual",
  method: "bank_transfer",
  amount: 20000,
  currency: "USD",
  paidAt: "2027-01-03T00:00:00.000Z",
  reference: "TRF-8841",
  note: null,
  createdAt: "2027-01-03T10:00:00.000Z",
};

describe("payments mapper", () => {
  it("maps a payment without its owner", () => {
    expect(toPaymentResponse(payment)).toEqual(response);
    expect(paymentResponseSchema.parse(response)).toEqual(response);
  });

  it.each([
    ["open", 36975, null, null],
    ["paid", 0, new Date("2027-01-03T00:00:00.000Z"), "2027-01-03T00:00:00.000Z"],
  ] as const)("maps only the balance of an %s invoice", (status, amountDue, paidAt, expected) => {
    const invoice = {
      id: payment.invoiceId,
      ownerId: payment.ownerId,
      status,
      amountPaid: 20000,
      amountDue,
      paidAt,
      publicTokenHash: "secret",
    } as InvoiceRow;

    const mapped = toRecordPaymentResponse({ payment, invoice });

    expect(mapped).toEqual({
      payment: response,
      invoice: { id: invoice.id, status, amountPaid: 20000, amountDue, paidAt: expected },
    });
    expect(recordPaymentResponseSchema.parse(mapped)).toEqual(mapped);
  });

  it("maps a page", () => {
    expect(toPaymentListResponse({ data: [payment], nextCursor: "next" })).toEqual({
      data: [response],
      nextCursor: "next",
    });
  });
});
