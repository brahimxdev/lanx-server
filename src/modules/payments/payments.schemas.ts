import { z } from "zod";
import {
  countryCode,
  listResponseSchema,
  minorAmount,
  paginationQuery,
} from "@/core/http/index.js";
import { INVOICE_STATUSES } from "@/modules/invoices/domain/invoice-status.js";
import { ACCOUNT_STATUSES } from "./domain/account-status.js";
import {
  MANUAL_PAYMENT_METHODS,
  PAYMENT_ENTITY_TYPES,
  PAYMENT_METHODS,
  PAYMENT_PROVIDERS,
} from "./domain/payment.js";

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

export const startOnboardingRequestSchema = z.strictObject({
  country: countryCode.optional(),
  entityType: z.enum(PAYMENT_ENTITY_TYPES).optional(),
});
export type StartOnboardingRequest = z.infer<typeof startOnboardingRequestSchema>;

export const paymentAccountResponseSchema = z.object({
  status: z.enum(ACCOUNT_STATUSES),
  country: z.string().length(2).nullable(),
  entityType: z.enum(PAYMENT_ENTITY_TYPES).nullable(),
  collectableCurrencies: z.array(z.string().length(3)),
  payoutsActive: z.boolean(),
  requirementsDue: z.boolean(),
  syncedAt: z.iso.datetime().nullable(),
});
export type PaymentAccountResponse = z.infer<typeof paymentAccountResponseSchema>;

export const onboardingLinkResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type OnboardingLinkResponse = z.infer<typeof onboardingLinkResponseSchema>;

export const dashboardLinkResponseSchema = z.object({ url: z.url() });
export type DashboardLinkResponse = z.infer<typeof dashboardLinkResponseSchema>;

export const paymentOptionsResponseSchema = z.object({
  payable: z.boolean(),
  amountDue: z.number().int(),
  currency: z.string().length(3),
  methods: z.array(z.enum(PAYMENT_METHODS)),
});
export type PaymentOptionsResponse = z.infer<typeof paymentOptionsResponseSchema>;

export const checkoutResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type CheckoutResponse = z.infer<typeof checkoutResponseSchema>;
