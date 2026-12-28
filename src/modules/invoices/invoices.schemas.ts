import { z } from "zod";
import { ACTIVITY_ACTORS } from "@/core/activity/index.js";
import {
  currencyCode,
  isoDate,
  listResponseSchema,
  minorAmount,
  paginationQuery,
  quantity,
  uuid,
} from "@/core/http/index.js";
import { INVOICE_PROBLEMS } from "./domain/invoice-sendability.js";
import { INVOICE_LINE_KINDS, INVOICE_STATUSES } from "./domain/invoice-status.js";

const nullableText = z.string().nullable();

const snapshotAddressSchema = z.strictObject({
  line1: nullableText,
  line2: nullableText,
  city: nullableText,
  region: nullableText,
  postalCode: nullableText,
  country: nullableText,
});

export const clientSnapshotSchema = z.strictObject({
  displayName: z.string(),
  companyName: nullableText,
  firstName: nullableText,
  lastName: nullableText,
  email: z.string(),
  phone: nullableText,
  address: snapshotAddressSchema,
  taxId: nullableText,
});
export type ClientSnapshot = z.infer<typeof clientSnapshotSchema>;

export const senderSnapshotSchema = z.strictObject({
  businessName: z.string(),
  legalName: nullableText,
  email: z.string(),
  taxId: nullableText,
  address: snapshotAddressSchema,
  logoUrl: nullableText,
  logoFileId: uuid.nullable(),
});
export type SenderSnapshot = z.infer<typeof senderSnapshotSchema>;

const invoiceLineInput = z.strictObject({
  description: z.string().trim().min(1).max(1000),
  quantity,
  unitAmount: minorAmount,
});
export type InvoiceLineInput = z.infer<typeof invoiceLineInput>;

const customFields = {
  clientId: uuid,
  currency: currencyCode,
  // Position 0 is kept for a milestone line, so 99 and not 100.
  lineItems: z.array(invoiceLineInput).max(99),
  discount: minorAmount,
  taxRateBps: z.number().int().min(0).max(10000),
  dueOn: isoDate.nullable(),
  notes: z.string().trim().max(5000).nullable(),
};

export const createInvoiceRequestSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("milestone"), milestoneId: uuid }),
  z.strictObject({
    source: z.literal("custom"),
    clientId: customFields.clientId,
    currency: customFields.currency,
    lineItems: customFields.lineItems.default([]),
    discount: customFields.discount.default(0),
    taxRateBps: customFields.taxRateBps.default(0),
    dueOn: customFields.dueOn.default(null),
    notes: customFields.notes.default(null),
  }),
]);
export type CreateInvoiceRequest = z.infer<typeof createInvoiceRequestSchema>;
export type CreateCustomInvoiceRequest = Extract<CreateInvoiceRequest, { source: "custom" }>;

export const updateInvoiceRequestSchema = z
  .strictObject(customFields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateInvoiceRequest = z.infer<typeof updateInvoiceRequestSchema>;

export const voidInvoiceRequestSchema = z.strictObject({
  reason: z.string().trim().max(1000).nullable().optional(),
});
export type VoidInvoiceRequest = z.infer<typeof voidInvoiceRequestSchema>;

const invoiceLineResponseSchema = z.object({
  id: z.uuid(),
  kind: z.enum(INVOICE_LINE_KINDS),
  description: z.string(),
  quantity: z.number(),
  unitAmount: z.number().int(),
  amount: z.number().int(),
});

// Owner only: snapshots and token columns never appear here.
export const invoiceResponseSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(INVOICE_STATUSES),
  overdue: z.boolean(),
  clientId: z.uuid(),
  projectId: z.uuid().nullable(),
  milestoneId: z.uuid().nullable(),
  currency: z.string().length(3),
  lineItems: z.array(invoiceLineResponseSchema),
  subtotal: z.number().int(),
  discount: z.number().int(),
  taxRateBps: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
  amountPaid: z.number().int(),
  amountDue: z.number().int(),
  dueOn: z.iso.date().nullable(),
  notes: z.string().nullable(),
  problems: z.array(z.enum(INVOICE_PROBLEMS)),
  publicUrl: z.string().nullable(),
  pdfFileId: z.uuid().nullable(),
  sentAt: z.iso.datetime().nullable(),
  viewedAt: z.iso.datetime().nullable(),
  paidAt: z.iso.datetime().nullable(),
  voidedAt: z.iso.datetime().nullable(),
  voidReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type InvoiceResponse = z.infer<typeof invoiceResponseSchema>;

export const INVOICE_SORTS = ["-createdAt", "createdAt"] as const;
export type InvoiceSort = (typeof INVOICE_SORTS)[number];

export const listInvoicesQuerySchema = z.strictObject({
  ...paginationQuery.shape,
  status: z.enum(INVOICE_STATUSES).optional(),
  clientId: uuid.optional(),
  projectId: uuid.optional(),
  overdue: z.literal("true").optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(INVOICE_SORTS).default("-createdAt"),
});
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;

export const invoiceListItemSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(INVOICE_STATUSES),
  overdue: z.boolean(),
  clientId: z.uuid(),
  clientName: z.string(),
  projectId: z.uuid().nullable(),
  currency: z.string().length(3),
  total: z.number().int(),
  amountDue: z.number().int(),
  dueOn: z.iso.date().nullable(),
  sentAt: z.iso.datetime().nullable(),
  paidAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type InvoiceListItem = z.infer<typeof invoiceListItemSchema>;

export const listInvoicesResponseSchema = listResponseSchema(invoiceListItemSchema);
export type ListInvoicesResponse = z.infer<typeof listInvoicesResponseSchema>;

export const activityQuerySchema = paginationQuery;
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

export const activityItemSchema = z.object({
  id: z.uuid(),
  action: z.string(),
  actor: z.enum(ACTIVITY_ACTORS),
  occurredAt: z.iso.datetime(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

export const activityListResponseSchema = listResponseSchema(activityItemSchema);
export type ActivityListResponse = z.infer<typeof activityListResponseSchema>;

// Public: no ids, line kinds, void reason, payment details or token data.
export const publicInvoiceResponseSchema = z.strictObject({
  number: z.string(),
  status: z.enum(INVOICE_STATUSES),
  overdue: z.boolean(),
  currency: z.string().length(3),
  lineItems: z.array(
    z.strictObject({
      description: z.string(),
      quantity: z.number(),
      unitAmount: z.number().int(),
      amount: z.number().int(),
    }),
  ),
  subtotal: z.number().int(),
  discount: z.number().int(),
  taxRateBps: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
  amountPaid: z.number().int(),
  amountDue: z.number().int(),
  dueOn: z.iso.date().nullable(),
  notes: z.string().nullable(),
  sentAt: z.iso.datetime().nullable(),
  paidAt: z.iso.datetime().nullable(),
  pdfReady: z.boolean(),
  from: z.strictObject({
    businessName: z.string(),
    legalName: nullableText,
    email: z.string(),
    taxId: nullableText,
    address: snapshotAddressSchema,
    logoUrl: nullableText,
  }),
  to: z.strictObject({
    displayName: z.string(),
    email: z.string(),
    address: snapshotAddressSchema,
    taxId: nullableText,
  }),
});
export type PublicInvoiceResponse = z.infer<typeof publicInvoiceResponseSchema>;
