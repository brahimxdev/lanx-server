import { z } from "zod";
import { listResponseSchema, minorAmount, paginationQuery } from "@/core/http/index.js";
import { INVOICE_STATUSES } from "@/modules/invoices/domain/invoice-status.js";
import { MANUAL_PAYMENT_METHODS, PAYMENT_METHODS, PAYMENT_PROVIDERS } from "./domain/payment.js";

export const recordPaymentRequestSchema = z.strictObject({
  amount: minorAmount.min(1),
  method: z.enum(MANUAL_PAYMENT_METHODS),
  // Postgres has no year 0, so 0000-01-01 would pass Zod and fail the insert.
  paidAt: z.iso.datetime().regex(/^(?!0000)/, "Year 0001 or later"),
  reference: z.string().trim().max(200).nullable().default(null),
  note: z.string().trim().max(1000).nullable().default(null),
});
export type RecordPaymentRequest = z.infer<typeof recordPaymentRequestSchema>;

export const listPaymentsQuerySchema = paginationQuery;
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

export const paymentResponseSchema = z.object({
  id: z.uuid(),
  invoiceId: z.uuid(),
  provider: z.enum(PAYMENT_PROVIDERS),
  method: z.enum(PAYMENT_METHODS),
  amount: z.number().int(),
  currency: z.string().length(3),
  paidAt: z.iso.datetime(),
  reference: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type PaymentResponse = z.infer<typeof paymentResponseSchema>;

export const recordPaymentResponseSchema = z.object({
  payment: paymentResponseSchema,
  invoice: z.object({
    id: z.uuid(),
    status: z.enum(INVOICE_STATUSES),
    amountPaid: z.number().int(),
    amountDue: z.number().int(),
    paidAt: z.iso.datetime().nullable(),
  }),
});
export type RecordPaymentResponse = z.infer<typeof recordPaymentResponseSchema>;

export const listPaymentsResponseSchema = listResponseSchema(paymentResponseSchema);
export type ListPaymentsResponse = z.infer<typeof listPaymentsResponseSchema>;
