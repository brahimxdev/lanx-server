import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { ProjectStatus } from "./domain/project-status.js";
import {
  type MilestoneRow,
  type NewMilestoneRow,
  type NewProjectRow,
  type ProjectRow,
  milestones,
  projects,
} from "./projects.tables.js";

export type NewProject = Pick<
  NewProjectRow,
  | "ownerId"
  | "clientId"
  | "contractId"
  | "title"
  | "description"
  | "currency"
  | "billingType"
  | "totalAmount"
  | "taxRateBps"
>;

export type NewMilestone = Pick<
  NewMilestoneRow,
  | "ownerId"
  | "projectId"
  | "position"
  | "title"
  | "description"
  | "amount"
  | "dueOn"
  | "invoiceTrigger"
>;

export type ProjectTransitionPatch = { status: ProjectStatus } & Partial<
  Pick<NewProjectRow, "completedAt" | "archivedAt">
>;

@Injectable()
export class ProjectsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewProject): Promise<ProjectRow> {
    const [row] = await tx.insert(projects).values(data).returning();
    if (!row) throw new Error("Insert into projects returned no row");
    return row;
  }

  async insertMilestones(tx: DbExecutor, rows: NewMilestone[]): Promise<MilestoneRow[]> {
    if (rows.length === 0) return [];
    return tx.insert(milestones).values(rows).returning();
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<ProjectRow | null> {
    const [row] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  async findMilestonesForOwner(
    ownerId: string,
    projectId: string,
    tx: DbExecutor = this.db,
  ): Promise<MilestoneRow[]> {
    return tx
      .select()
      .from(milestones)
      .where(and(eq(milestones.projectId, projectId), eq(milestones.ownerId, ownerId)))
      .orderBy(asc(milestones.position));
  }

  async lockForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<ProjectRow | null> {
    const [row] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .limit(1)
      .for("update");
    return row ?? null;
  }

  async transitionForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly ProjectStatus[],
    patch: ProjectTransitionPatch,
  ): Promise<ProjectRow | null> {
    const [row] = await tx
      .update(projects)
      .set(patch)
      .where(
        and(
          eq(projects.id, id),
          eq(projects.ownerId, ownerId),
          inArray(projects.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }
}
