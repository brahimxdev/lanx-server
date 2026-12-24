import type { MilestoneInput } from "@/core/billing/index.js";
import { sumMinor } from "@/core/money/index.js";
import type { NewMilestone } from "./projects.repository.js";
import type { MilestoneResponse, ProjectProgress, ProjectResponse } from "./projects.schemas.js";
import type { MilestoneRow, ProjectRow } from "./projects.tables.js";

export interface ProjectDetail {
  project: ProjectRow;
  milestones: MilestoneRow[];
}

export type MilestoneItem = Omit<NewMilestone, "ownerId" | "projectId">;

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export const toMilestoneItems = (milestones: readonly MilestoneInput[]): MilestoneItem[] =>
  milestones.map((milestone, position) => ({
    position,
    title: milestone.title,
    description: milestone.description || null,
    amount: milestone.amount,
    dueOn: milestone.dueOn ?? null,
    invoiceTrigger: milestone.invoiceTrigger,
  }));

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
