import { z } from "zod";
import { ACTIVITY_ACTORS } from "@/core/activity/index.js";
import { BILLING_TYPES, INVOICE_TRIGGERS, milestoneInput } from "@/core/billing/index.js";
import {
  currencyCode,
  listResponseSchema,
  minorAmount,
  paginationQuery,
  uuid,
} from "@/core/http/index.js";
import { MILESTONE_STATUSES } from "./domain/milestone-status.js";
import { PROJECT_STATUSES } from "./domain/project-status.js";

const createSchedule = z.strictObject({
  billingType: z.enum(BILLING_TYPES),
  totalAmount: minorAmount,
  milestones: z.array(milestoneInput).max(50),
});
export type CreateSchedule = z.infer<typeof createSchedule>;

export const createProjectRequestSchema = z.strictObject({
  clientId: uuid,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullable().default(null),
  currency: currencyCode,
  taxRateBps: z.number().int().min(0).max(10000).default(0),
  schedule: createSchedule,
});
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

const updateSchedule = createSchedule.extend({
  milestones: z.array(milestoneInput.extend({ id: uuid.optional() })).max(50),
});

// No defaults: a filled-in tax rate would count as changing a contract-based project's terms.
export const updateProjectRequestSchema = z
  .strictObject({
    clientId: uuid.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    currency: currencyCode.optional(),
    taxRateBps: z.number().int().min(0).max(10000).optional(),
    schedule: updateSchedule.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateProjectRequest = z.infer<typeof updateProjectRequestSchema>;

export const milestoneResponseSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  position: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  amount: z.number().int(),
  dueOn: z.iso.date().nullable(),
  invoiceTrigger: z.enum(INVOICE_TRIGGERS),
  status: z.enum(MILESTONE_STATUSES),
  completedAt: z.iso.datetime().nullable(),
  invoiceId: z.uuid().nullable(),
});
export type MilestoneResponse = z.infer<typeof milestoneResponseSchema>;

const progressSchema = z.object({
  completedMilestones: z.number().int(),
  totalMilestones: z.number().int(),
  completedAmount: z.number().int(),
});
export type ProjectProgress = z.infer<typeof progressSchema>;

export const projectResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(PROJECT_STATUSES),
  clientId: z.uuid(),
  contractId: z.uuid().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  currency: z.string().length(3),
  taxRateBps: z.number().int(),
  schedule: z.object({
    billingType: z.enum(BILLING_TYPES),
    totalAmount: z.number().int(),
    milestones: z.array(milestoneResponseSchema),
  }),
  progress: progressSchema,
  completedAt: z.iso.datetime().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProjectResponse = z.infer<typeof projectResponseSchema>;

// createdAt sorts by the UUIDv7 id.
export const PROJECT_SORTS = ["-createdAt", "createdAt"] as const;
export type ProjectSort = (typeof PROJECT_SORTS)[number];

export const listProjectsQuerySchema = z.strictObject({
  ...paginationQuery.shape,
  status: z.enum(PROJECT_STATUSES).optional(),
  clientId: uuid.optional(),
  contractId: uuid.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(PROJECT_SORTS).default("-createdAt"),
});
export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

export const projectListItemSchema = z.object({
  id: z.uuid(),
  status: z.enum(PROJECT_STATUSES),
  clientId: z.uuid(),
  clientName: z.string(),
  contractId: z.uuid().nullable(),
  title: z.string(),
  currency: z.string().length(3),
  totalAmount: z.number().int(),
  progress: progressSchema,
  completedAt: z.iso.datetime().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProjectListItem = z.infer<typeof projectListItemSchema>;

export const listProjectsResponseSchema = listResponseSchema(projectListItemSchema);
export type ListProjectsResponse = z.infer<typeof listProjectsResponseSchema>;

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
