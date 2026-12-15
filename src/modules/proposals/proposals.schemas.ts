import { z } from "zod";
import { currencyCode, isoDate, minorAmount, quantity, uuid } from "@/core/http/index.js";
import { BILLING_TYPES, INVOICE_TRIGGERS } from "./domain/billing.js";
import { PROPOSAL_PROBLEMS } from "./domain/proposal-sendability.js";
import { PROPOSAL_STATUSES } from "./domain/proposal-status.js";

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
});
export type SenderSnapshot = z.infer<typeof senderSnapshotSchema>;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const lineItemInput = z.strictObject({
  description: z.string().trim().min(1).max(1000),
  quantity,
  unitAmount: minorAmount,
});
export type LineItemInput = z.infer<typeof lineItemInput>;

// No .refine (keeps OpenAPI conversion): on_due_date without dueOn is checked in the service.
export const milestoneInput = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: optionalText(1000),
  amount: minorAmount.min(1),
  dueOn: isoDate.nullable().optional(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS).default("on_completion"),
});
export type MilestoneInput = z.infer<typeof milestoneInput>;

const proposalFields = {
  clientId: uuid,
  title: z.string().trim().min(1).max(200),
  summary: optionalText(10000),
  terms: optionalText(10000),
  currency: currencyCode,
  billingType: z.enum(BILLING_TYPES),
  discount: minorAmount,
  taxRateBps: z.number().int().min(0).max(10000),
  validUntilOn: isoDate.nullable(),
  lineItems: z.array(lineItemInput).max(100),
  milestones: z.array(milestoneInput).max(50),
};

export const createProposalRequestSchema = z.strictObject({
  clientId: proposalFields.clientId,
  title: proposalFields.title,
  summary: proposalFields.summary,
  terms: proposalFields.terms,
  currency: proposalFields.currency,
  billingType: proposalFields.billingType.default("fixed"),
  discount: proposalFields.discount.default(0),
  taxRateBps: proposalFields.taxRateBps.default(0),
  validUntilOn: proposalFields.validUntilOn.default(null),
  lineItems: proposalFields.lineItems.default([]),
  milestones: proposalFields.milestones.default([]),
});
export type CreateProposalRequest = z.infer<typeof createProposalRequestSchema>;

export const updateProposalRequestSchema = z
  .strictObject({
    clientId: proposalFields.clientId.optional(),
    title: proposalFields.title.optional(),
    summary: proposalFields.summary,
    terms: proposalFields.terms,
    currency: proposalFields.currency.optional(),
    billingType: proposalFields.billingType.optional(),
    discount: proposalFields.discount.optional(),
    taxRateBps: proposalFields.taxRateBps.optional(),
    validUntilOn: proposalFields.validUntilOn.optional(),
    lineItems: proposalFields.lineItems.optional(),
    milestones: proposalFields.milestones.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateProposalRequest = z.infer<typeof updateProposalRequestSchema>;

const lineItemResponseSchema = z.object({
  id: z.uuid(),
  description: z.string(),
  quantity: z.number(),
  unitAmount: z.number().int(),
  amount: z.number().int(),
});

const milestoneResponseSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  amount: z.number().int(),
  dueOn: z.iso.date().nullable(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS),
});

// Owner only: acceptance evidence, snapshots and token columns never appear here.
export const proposalResponseSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  revision: z.number().int(),
  clientId: z.uuid(),
  title: z.string(),
  summary: z.string().nullable(),
  terms: z.string().nullable(),
  currency: z.string().length(3),
  billingType: z.enum(BILLING_TYPES),
  lineItems: z.array(lineItemResponseSchema),
  milestones: z.array(milestoneResponseSchema),
  subtotal: z.number().int(),
  discount: z.number().int(),
  taxRateBps: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
  scheduleTarget: z.number().int(),
  scheduleTotal: z.number().int(),
  validUntilOn: z.iso.date().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  problems: z.array(z.enum(PROPOSAL_PROBLEMS)),
  publicUrl: z.string().nullable(),
  sentAt: z.iso.datetime().nullable(),
  viewedAt: z.iso.datetime().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  acceptedByName: z.string().nullable(),
  declinedAt: z.iso.datetime().nullable(),
  declineReason: z.string().nullable(),
  expiredAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProposalResponse = z.infer<typeof proposalResponseSchema>;
