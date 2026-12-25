import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { MilestoneItem } from "./domain/milestone-schedule.js";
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

export type ProjectPatch = Partial<
  Pick<
    NewProjectRow,
    "clientId" | "title" | "description" | "currency" | "billingType" | "totalAmount" | "taxRateBps"
  >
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

  async findByContractIdForOwner(
    ownerId: string,
    contractId: string,
    tx: DbExecutor = this.db,
  ): Promise<ProjectRow | null> {
    const [row] = await tx
      .select()
      .from(projects)
      .where(and(eq(projects.contractId, contractId), eq(projects.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // system
  async findContractIdsWithProject(
    contractIds: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<string[]> {
    if (contractIds.length === 0) return [];
    const rows = await tx
      .select({ contractId: projects.contractId })
      .from(projects)
      .where(inArray(projects.contractId, [...contractIds]));
    return rows.flatMap(({ contractId }) => contractId ?? []);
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

  async updateActiveForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    patch: ProjectPatch,
  ): Promise<ProjectRow | null> {
    const [row] = await tx
      .update(projects)
      .set(patch)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId), eq(projects.status, "active")))
      .returning();
    return row ?? null;
  }

  async deleteMilestonesForOwner(
    tx: DbExecutor,
    ownerId: string,
    projectId: string,
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    await tx
      .delete(milestones)
      .where(
        and(
          eq(milestones.projectId, projectId),
          eq(milestones.ownerId, ownerId),
          inArray(milestones.id, [...ids]),
        ),
      );
  }

  // Frees positions 0-49, so a reorder can't collide on milestones_project_position_key.
  async shiftMilestonesForOwner(tx: DbExecutor, ownerId: string, projectId: string): Promise<void> {
    await tx
      .update(milestones)
      .set({ position: sql`${milestones.position} + 50` })
      .where(and(eq(milestones.projectId, projectId), eq(milestones.ownerId, ownerId)));
  }

  async updateMilestoneForOwner(
    tx: DbExecutor,
    ownerId: string,
    projectId: string,
    id: string,
    item: MilestoneItem,
  ): Promise<void> {
    await tx
      .update(milestones)
      .set(item)
      .where(
        and(
          eq(milestones.id, id),
          eq(milestones.projectId, projectId),
          eq(milestones.ownerId, ownerId),
        ),
      );
  }

  async deleteForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    const deleted = await tx
      .delete(projects)
      .where(
        and(
          eq(projects.id, id),
          eq(projects.ownerId, ownerId),
          eq(projects.status, "active"),
          isNull(projects.contractId),
        ),
      )
      .returning({ id: projects.id });
    return deleted.length > 0;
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
