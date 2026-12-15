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

// createdAt sorts by the UUIDv7 id.
export const PROPOSAL_SORTS = ["-createdAt", "createdAt"] as const;
export type ProposalSort = (typeof PROPOSAL_SORTS)[number];

export const listProposalsQuerySchema = z.strictObject({
  ...paginationQuery.shape,
  status: z.enum(PROPOSAL_STATUSES).optional(),
  clientId: uuid.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(PROPOSAL_SORTS).default("-createdAt"),
});
export type ListProposalsQuery = z.infer<typeof listProposalsQuerySchema>;

export const proposalListItemSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  clientId: z.uuid(),
  clientName: z.string(),
  title: z.string(),
  currency: z.string().length(3),
  total: z.number().int(),
  validUntilOn: z.iso.date().nullable(),
  sentAt: z.iso.datetime().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProposalListItem = z.infer<typeof proposalListItemSchema>;

export const listProposalsResponseSchema = listResponseSchema(proposalListItemSchema);
export type ListProposalsResponse = z.infer<typeof listProposalsResponseSchema>;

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

// Public: no ids, owner settings, notes, evidence, decline reason or token data.
export const publicProposalResponseSchema = z.object({
  number: z.string(),
  status: z.enum(PROPOSAL_STATUSES),
  title: z.string(),
  summary: z.string().nullable(),
  terms: z.string().nullable(),
  currency: z.string().length(3),
  billingType: z.enum(BILLING_TYPES),
  lineItems: z.array(
    z.object({
      description: z.string(),
      quantity: z.number(),
      unitAmount: z.number().int(),
      amount: z.number().int(),
    }),
  ),
  milestones: z.array(
    z.object({
      title: z.string(),
      description: z.string().nullable(),
      amount: z.number().int(),
      dueOn: z.iso.date().nullable(),
    }),
  ),
  subtotal: z.number().int(),
  discount: z.number().int(),
  taxRateBps: z.number().int(),
  tax: z.number().int(),
  total: z.number().int(),
  validUntilOn: z.iso.date().nullable(),
  sentAt: z.iso.datetime().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  acceptedByName: z.string().nullable(),
  declinedAt: z.iso.datetime().nullable(),
  from: z.object({
    businessName: z.string(),
    legalName: z.string().nullable(),
    email: z.string(),
    taxId: z.string().nullable(),
    address: snapshotAddressSchema,
    logoUrl: z.string().nullable(),
  }),
  to: z.object({
    displayName: z.string(),
    email: z.string(),
    address: snapshotAddressSchema,
    taxId: z.string().nullable(),
  }),
});
export type PublicProposalResponse = z.infer<typeof publicProposalResponseSchema>;

export const acceptProposalRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  agree: z.literal(true),
});
export type AcceptProposalRequest = z.infer<typeof acceptProposalRequestSchema>;

export const declineProposalRequestSchema = z.strictObject({
  reason: optionalText(1000),
});
export type DeclineProposalRequest = z.infer<typeof declineProposalRequestSchema>;
