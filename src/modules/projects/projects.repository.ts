import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, gt, inArray, isNull, lt, lte, ne, type SQL, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { type KeysetCursor, afterKey, keysetOrder } from "@/core/database/keyset.js";
import { ilikeEscaped, toLikePattern } from "@/core/database/like.js";
import type { MilestoneStatus } from "./domain/milestone-status.js";
import type { ProjectStatus } from "./domain/project-status.js";
import type { MilestoneUpdate } from "./domain/schedule-diff.js";
import type { ProjectProgress, ProjectSort } from "./projects.schemas.js";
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

export interface MilestoneTransitionPatch {
  status: MilestoneStatus;
  completedAt: Date | null;
  autoInvoiceHandledAt?: null;
}

export interface UnbilledPage {
  afterId?: string | undefined;
  limit: number;
}

export interface UnbilledMilestone {
  id: string;
  ownerId: string;
  dueOn: string | null;
}

export interface ListProjectsOptions {
  status?: ProjectStatus | undefined;
  clientId?: string | undefined;
  contractId?: string | undefined;
  q?: string | undefined;
  sort: ProjectSort;
  limit: number;
  after?: KeysetCursor | undefined;
}

export type ProjectProgressRow = ProjectProgress & { projectId: string };

const KEYSET_COLUMNS = { id: projects.id };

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

  async findMilestoneByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<MilestoneRow | null> {
    const [row] = await tx
      .select()
      .from(milestones)
      .where(and(eq(milestones.id, id), eq(milestones.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForOwner(
    ownerId: string,
    options: ListProjectsOptions,
    tx: DbExecutor = this.db,
  ): Promise<ProjectRow[]> {
    const direction = options.sort === "createdAt" ? "asc" : "desc";

    return tx
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.ownerId, ownerId),
          options.status === undefined ? undefined : eq(projects.status, options.status),
          options.clientId === undefined ? undefined : eq(projects.clientId, options.clientId),
          options.contractId === undefined
            ? undefined
            : eq(projects.contractId, options.contractId),
          options.q === undefined
            ? undefined
            : ilikeEscaped(projects.title, toLikePattern(options.q)),
          options.after === undefined
            ? undefined
            : afterKey(KEYSET_COLUMNS, direction, options.after),
        ),
      )
      .orderBy(...keysetOrder(KEYSET_COLUMNS, direction))
      .limit(options.limit + 1);
  }

  async findProgressForOwner(
    ownerId: string,
    projectIds: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<ProjectProgressRow[]> {
    if (projectIds.length === 0) return [];
    const completed = sql`filter (where ${milestones.status} = 'completed')`;
    return tx
      .select({
        projectId: milestones.projectId,
        completedMilestones: sql`count(*) ${completed}`.mapWith(Number),
        totalMilestones: sql`count(*)`.mapWith(Number),
        completedAmount: sql`coalesce(sum(${milestones.amount}) ${completed}, 0)`.mapWith(Number),
      })
      .from(milestones)
      .where(and(eq(milestones.ownerId, ownerId), inArray(milestones.projectId, [...projectIds])))
      .groupBy(milestones.projectId);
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
    item: Omit<MilestoneUpdate, "id">,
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

  async transitionMilestoneForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly MilestoneStatus[],
    patch: MilestoneTransitionPatch,
  ): Promise<MilestoneRow | null> {
    const [row] = await tx
      .update(milestones)
      .set(patch)
      .where(
        and(
          eq(milestones.id, id),
          eq(milestones.ownerId, ownerId),
          inArray(milestones.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }

  async linkInvoiceForOwner(
    tx: DbExecutor,
    ownerId: string,
    milestoneId: string,
    invoiceId: string,
    handledAt: Date,
  ): Promise<MilestoneRow | null> {
    const [row] = await tx
      .update(milestones)
      .set({ invoiceId, autoInvoiceHandledAt: handledAt })
      .where(
        and(
          eq(milestones.id, milestoneId),
          eq(milestones.ownerId, ownerId),
          isNull(milestones.invoiceId),
        ),
      )
      .returning();
    return row ?? null;
  }

  async unlinkInvoiceForOwner(tx: DbExecutor, ownerId: string, invoiceId: string): Promise<void> {
    await tx
      .update(milestones)
      .set({ invoiceId: null })
      .where(and(eq(milestones.invoiceId, invoiceId), eq(milestones.ownerId, ownerId)));
  }

  async findMilestoneIdsByInvoiceForOwner(
    ownerId: string,
    invoiceIds: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<{ id: string; invoiceId: string | null }[]> {
    if (invoiceIds.length === 0) return [];
    return tx
      .select({ id: milestones.id, invoiceId: milestones.invoiceId })
      .from(milestones)
      .where(and(eq(milestones.ownerId, ownerId), inArray(milestones.invoiceId, [...invoiceIds])));
  }

  // system
  async findCompletedUnbilled(
    { completedBefore, ...page }: UnbilledPage & { completedBefore: Date },
    tx: DbExecutor = this.db,
  ): Promise<UnbilledMilestone[]> {
    return this.findUnbilled(
      and(
        eq(milestones.invoiceTrigger, "on_completion"),
        eq(milestones.status, "completed"),
        lt(milestones.completedAt, completedBefore),
      ),
      page,
      tx,
    );
  }

  // system
  async findDueUnbilled(
    { dueOnOrBefore, ...page }: UnbilledPage & { dueOnOrBefore: string },
    tx: DbExecutor = this.db,
  ): Promise<UnbilledMilestone[]> {
    return this.findUnbilled(
      and(eq(milestones.invoiceTrigger, "on_due_date"), lte(milestones.dueOn, dueOnOrBefore)),
      page,
      tx,
    );
  }

  private async findUnbilled(
    ready: SQL | undefined,
    { afterId, limit }: UnbilledPage,
    tx: DbExecutor,
  ): Promise<UnbilledMilestone[]> {
    return tx
      .select({ id: milestones.id, ownerId: milestones.ownerId, dueOn: milestones.dueOn })
      .from(milestones)
      .innerJoin(projects, eq(projects.id, milestones.projectId))
      .where(
        and(
          ready,
          isNull(milestones.invoiceId),
          isNull(milestones.autoInvoiceHandledAt),
          ne(projects.status, "archived"),
          afterId === undefined ? undefined : gt(milestones.id, afterId),
        ),
      )
      .orderBy(asc(milestones.id))
      .limit(limit);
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
