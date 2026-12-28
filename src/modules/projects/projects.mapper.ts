import type { ActivityEventRow } from "@/core/activity/index.js";
import type { Page } from "@/core/http/index.js";
import { sumMinor } from "@/core/money/index.js";
import type { ProjectPatch } from "./projects.repository.js";
import type {
  ActivityListResponse,
  ListProjectsResponse,
  MilestoneResponse,
  ProjectListItem,
  ProjectProgress,
  ProjectResponse,
  UpdateProjectRequest,
} from "./projects.schemas.js";
import type { MilestoneRow, ProjectRow } from "./projects.tables.js";

export interface ProjectDetail {
  project: ProjectRow;
  milestones: MilestoneRow[];
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export const toProjectPatch = (body: UpdateProjectRequest): ProjectPatch => ({
  ...(body.clientId !== undefined && { clientId: body.clientId }),
  ...(body.title !== undefined && { title: body.title }),
  ...(body.description !== undefined && { description: body.description || null }),
  ...(body.currency !== undefined && { currency: body.currency }),
  ...(body.taxRateBps !== undefined && { taxRateBps: body.taxRateBps }),
  ...(body.schedule !== undefined && {
    billingType: body.schedule.billingType,
    totalAmount: body.schedule.totalAmount,
  }),
});

export const progressOf = (
  milestones: readonly Pick<MilestoneRow, "status" | "amount">[],
): ProjectProgress => {
  const completed = milestones.filter((milestone) => milestone.status === "completed");
  return {
    completedMilestones: completed.length,
    totalMilestones: milestones.length,
    completedAmount: sumMinor(completed.map((milestone) => milestone.amount)),
  };
};

export const toMilestoneResponse = (milestone: MilestoneRow): MilestoneResponse => ({
  id: milestone.id,
  projectId: milestone.projectId,
  position: milestone.position,
  title: milestone.title,
  description: milestone.description,
  amount: milestone.amount,
  dueOn: milestone.dueOn,
  invoiceTrigger: milestone.invoiceTrigger,
  status: milestone.status,
  completedAt: iso(milestone.completedAt),
  invoiceId: milestone.invoiceId,
});

export const toProjectResponse = ({ project, milestones }: ProjectDetail): ProjectResponse => ({
  id: project.id,
  status: project.status,
  clientId: project.clientId,
  contractId: project.contractId,
  title: project.title,
  description: project.description,
  currency: project.currency,
  taxRateBps: project.taxRateBps,
  schedule: {
    billingType: project.billingType,
    totalAmount: project.totalAmount,
    milestones: [...milestones].sort((a, b) => a.position - b.position).map(toMilestoneResponse),
  },
  progress: progressOf(milestones),
  completedAt: iso(project.completedAt),
  archivedAt: iso(project.archivedAt),
  createdAt: project.createdAt.toISOString(),
  updatedAt: project.updatedAt.toISOString(),
});

export type ProjectListRow = ProjectRow & { clientName: string; progress: ProjectProgress };

export const toProjectListItem = (row: ProjectListRow): ProjectListItem => ({
  id: row.id,
  status: row.status,
  clientId: row.clientId,
  clientName: row.clientName,
  contractId: row.contractId,
  title: row.title,
  currency: row.currency,
  totalAmount: row.totalAmount,
  progress: row.progress,
  completedAt: iso(row.completedAt),
  archivedAt: iso(row.archivedAt),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toProjectListResponse = (page: Page<ProjectListRow>): ListProjectsResponse => ({
  data: page.data.map(toProjectListItem),
  nextCursor: page.nextCursor,
});

export const toActivityListResponse = (page: Page<ActivityEventRow>): ActivityListResponse => ({
  data: page.data.map((event) => ({
    id: event.id,
    action: event.action,
    actor: event.actor,
    occurredAt: event.occurredAt.toISOString(),
    data: event.data,
  })),
  nextCursor: page.nextCursor,
});
