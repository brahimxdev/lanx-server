import type { DbExecutor } from "@/core/database/database.types.js";
import type { NewMilestone, NewProject } from "@/modules/projects/projects.repository.js";
import {
  type MilestoneRow,
  type NewMilestoneRow,
  type NewProjectRow,
  type ProjectRow,
  milestones,
  projects,
} from "@/modules/projects/projects.tables.js";

export const buildProject = (
  ownerId: string,
  clientId: string,
  overrides: Partial<NewProject> = {},
): NewProject => ({
  contractId: null,
  title: "Brand refresh",
  description: "Kick-off call on Monday.",
  currency: "USD",
  billingType: "milestone",
  totalAmount: 190000,
  taxRateBps: 750,
  ...overrides,
  ownerId,
  clientId,
});

type MilestoneItem = Omit<NewMilestoneRow, "ownerId" | "projectId">;

export const buildMilestones = (): Omit<NewMilestone, "ownerId" | "projectId">[] => [
  {
    position: 0,
    title: "Deposit",
    description: null,
    amount: 90000,
    dueOn: "2027-04-01",
    invoiceTrigger: "on_due_date",
  },
  {
    position: 1,
    title: "Delivery",
    description: "Final files",
    amount: 100000,
    dueOn: null,
    invoiceTrigger: "on_completion",
  },
];

export interface InsertedProject {
  project: ProjectRow;
  milestones: MilestoneRow[];
}

type ProjectOverrides = Partial<NewProjectRow> & { milestones?: MilestoneItem[] };

export const insertProject = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  { milestones: items = buildMilestones(), ...overrides }: ProjectOverrides = {},
): Promise<InsertedProject> => {
  const totalAmount = items.reduce((total, item) => total + item.amount, 0);
  const [project] = await db
    .insert(projects)
    .values({
      ...buildProject(ownerId, clientId, { totalAmount }),
      ...overrides,
      ownerId,
      clientId,
    })
    .returning();
  if (!project) throw new Error("insertProject returned no row");
  const rows = await db
    .insert(milestones)
    .values(items.map((item) => ({ ...item, ownerId, projectId: project.id })))
    .returning();
  return { project, milestones: rows };
};

export const insertCompletedProject = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  { milestones: items = buildMilestones(), ...overrides }: ProjectOverrides = {},
): Promise<InsertedProject> => {
  const completedAt = overrides.completedAt ?? new Date();
  return insertProject(db, ownerId, clientId, {
    status: "completed",
    ...overrides,
    completedAt,
    milestones: items.map((item) => ({ ...item, status: "completed", completedAt })),
  });
};

export const insertArchivedProject = async (
  db: DbExecutor,
  ownerId: string,
  clientId: string,
  overrides: ProjectOverrides = {},
): Promise<InsertedProject> => {
  const insert = overrides.completedAt ? insertCompletedProject : insertProject;
  return insert(db, ownerId, clientId, {
    archivedAt: new Date(),
    ...overrides,
    status: "archived",
  });
};
