import { z } from "zod";
import { ACTIVITY_ACTORS } from "@/core/activity/index.js";
import { BILLING_TYPES, INVOICE_TRIGGERS, milestoneInput } from "@/core/billing/index.js";
import {
  currencyCode,
  isoDate,
  listResponseSchema,
  minorAmount,
  paginationQuery,
  uuid,
} from "@/core/http/index.js";
import { CONTRACT_PROBLEMS } from "./domain/contract-sendability.js";
import { CONTRACT_STATUSES } from "./domain/contract-status.js";
import { SIGNER_PARTIES } from "./domain/signature.js";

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

export const scheduleItemSchema = z.strictObject({
  position: z.number().int().min(0).max(49),
  title: z.string().min(1).max(200),
  description: z.string().max(1000).nullable(),
  amount: minorAmount.min(1),
  dueOn: isoDate.nullable(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS),
});
export type ScheduleItem = z.infer<typeof scheduleItemSchema>;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const scheduleInput = z.strictObject({
  billingType: z.enum(BILLING_TYPES),
  totalAmount: minorAmount,
  milestones: z.array(milestoneInput).max(50),
});
export type ScheduleInput = z.infer<typeof scheduleInput>;

const contractFields = {
  clientId: uuid,
  title: z.string().trim().min(1).max(200),
  scope: optionalText(120000),
  terms: optionalText(10000),
  currency: currencyCode,
  taxRateBps: z.number().int().min(0).max(10000),
  schedule: scheduleInput,
};

export const createContractRequestSchema = z.strictObject({
  clientId: contractFields.clientId,
  title: contractFields.title,
  scope: contractFields.scope.default(null),
  terms: contractFields.terms.default(null),
  currency: contractFields.currency,
  taxRateBps: contractFields.taxRateBps.default(0),
  schedule: contractFields.schedule.default({
    billingType: "fixed",
    totalAmount: 0,
    milestones: [],
  }),
});
export type CreateContractRequest = z.infer<typeof createContractRequestSchema>;

export const updateContractRequestSchema = z
  .strictObject({
    clientId: contractFields.clientId.optional(),
    title: contractFields.title.optional(),
    scope: contractFields.scope,
    terms: contractFields.terms,
    currency: contractFields.currency.optional(),
    taxRateBps: contractFields.taxRateBps.optional(),
    schedule: contractFields.schedule.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateContractRequest = z.infer<typeof updateContractRequestSchema>;

export const signatureInput = z.strictObject({
  name: z.string().trim().min(1).max(200),
  agree: z.literal(true),
});

export const sendContractRequestSchema = signatureInput;
export type SendContractRequest = z.infer<typeof sendContractRequestSchema>;

export const signContractRequestSchema = signatureInput.extend({
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SignContractRequest = z.infer<typeof signContractRequestSchema>;

export const voidContractRequestSchema = z.strictObject({
  reason: z.string().trim().max(1000).nullable().optional(),
});
export type VoidContractRequest = z.infer<typeof voidContractRequestSchema>;

const contractSignatureResponseSchema = z.object({
  party: z.enum(SIGNER_PARTIES),
  name: z.string(),
  email: z.string(),
  signedAt: z.iso.datetime(),
});

// Owner only: no signature evidence, snapshots or token columns.
export const contractResponseSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(CONTRACT_STATUSES),
  revision: z.number().int(),
  proposalId: z.uuid().nullable(),
  clientId: z.uuid(),
  title: z.string(),
  scope: z.string().nullable(),
  terms: z.string().nullable(),
  currency: z.string().length(3),
  taxRateBps: z.number().int(),
  schedule: z.object({
    billingType: z.enum(BILLING_TYPES),
    totalAmount: z.number().int(),
    milestones: z.array(scheduleItemSchema),
  }),
  scheduleTotal: z.number().int(),
  problems: z.array(z.enum(CONTRACT_PROBLEMS)),
  contentHash: z.string().nullable(),
  publicUrl: z.string().nullable(),
  signatures: z.array(contractSignatureResponseSchema),
  sentAt: z.iso.datetime().nullable(),
  viewedAt: z.iso.datetime().nullable(),
  signedAt: z.iso.datetime().nullable(),
  voidedAt: z.iso.datetime().nullable(),
  voidReason: z.string().nullable(),
  signedPdfFileId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ContractResponse = z.infer<typeof contractResponseSchema>;

// createdAt sorts by the UUIDv7 id.
export const CONTRACT_SORTS = ["-createdAt", "createdAt"] as const;
export type ContractSort = (typeof CONTRACT_SORTS)[number];

export const listContractsQuerySchema = z.strictObject({
  ...paginationQuery.shape,
  status: z.enum(CONTRACT_STATUSES).optional(),
  clientId: uuid.optional(),
  proposalId: uuid.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(CONTRACT_SORTS).default("-createdAt"),
});
export type ListContractsQuery = z.infer<typeof listContractsQuerySchema>;

export const contractListItemSchema = z.object({
  id: z.uuid(),
  number: z.string(),
  status: z.enum(CONTRACT_STATUSES),
  clientId: z.uuid(),
  clientName: z.string(),
  proposalId: z.uuid().nullable(),
  title: z.string(),
  currency: z.string().length(3),
  totalAmount: z.number().int(),
  sentAt: z.iso.datetime().nullable(),
  signedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ContractListItem = z.infer<typeof contractListItemSchema>;

export const listContractsResponseSchema = listResponseSchema(contractListItemSchema);
export type ListContractsResponse = z.infer<typeof listContractsResponseSchema>;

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

// Public: no ids, signer emails, evidence, void reason, token data or invoice triggers.
export const publicContractResponseSchema = z.object({
  number: z.string(),
  status: z.enum(CONTRACT_STATUSES),
  revision: z.number().int(),
  title: z.string(),
  scope: z.string().nullable(),
  terms: z.string().nullable(),
  currency: z.string().length(3),
  taxRateBps: z.number().int(),
  schedule: z.object({
    billingType: z.enum(BILLING_TYPES),
    totalAmount: z.number().int(),
    milestones: z.array(
      z.object({
        title: z.string(),
        description: z.string().nullable(),
        amount: z.number().int(),
        dueOn: z.iso.date().nullable(),
      }),
    ),
  }),
  contentHash: z.string(),
  consent: z.object({ version: z.string(), text: z.string() }),
  signatures: z.array(
    z.object({
      party: z.enum(SIGNER_PARTIES),
      name: z.string(),
      signedAt: z.iso.datetime(),
    }),
  ),
  sentAt: z.iso.datetime().nullable(),
  signedAt: z.iso.datetime().nullable(),
  pdfReady: z.boolean(),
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
export type PublicContractResponse = z.infer<typeof publicContractResponseSchema>;
