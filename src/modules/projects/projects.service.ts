import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type ActivityEventRow, ActivityRecorder } from "@/core/activity/index.js";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { isForeignKeyViolation, isUniqueViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  decodeCursor,
  encodeCursor,
  type FieldError,
  type Page,
  toPage,
} from "@/core/http/index.js";
import { MoneyRangeError } from "@/core/money/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { Clock } from "@/core/time/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import {
  type MilestoneItem,
  type ProjectScheduleProblem,
  type ScheduleInput,
  problemsOf,
  toMilestoneItems,
} from "./domain/milestone-schedule.js";
import { allowedFrom, type MilestoneAction, targetOf } from "./domain/milestone-status.js";
import {
  allowedFrom as projectAllowedFrom,
  assertTransition,
  type ProjectAction,
  type ProjectStatus,
  restoreTarget,
} from "./domain/project-status.js";
import { diffSchedule, type ScheduleDiff } from "./domain/schedule-diff.js";
import { ProjectsErrors } from "./projects.errors.js";
import { milestoneCompleted } from "./projects.events.js";
import {
  type ProjectDetail,
  type ProjectListRow,
  progressOf,
  toProjectPatch,
} from "./projects.mapper.js";
import {
  type NewProject,
  type ProjectTransitionPatch,
  ProjectsRepository,
  type UnbilledMilestone,
  type UnbilledPage,
} from "./projects.repository.js";
import type {
  ActivityQuery,
  CreateProjectRequest,
  CreateSchedule,
  ListProjectsQuery,
  UpdateProjectRequest,
} from "./projects.schemas.js";
import type { MilestoneRow, ProjectRow } from "./projects.tables.js";

interface LockedMilestone {
  project: ProjectRow;
  milestone: MilestoneRow;
}

const projectNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Project not found." });

const milestoneNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Milestone not found." });

const validationFailed = (errors: FieldError[]) =>
  new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });

const assertDueDates = (schedule: CreateSchedule): void => {
  const errors: FieldError[] = schedule.milestones.flatMap((milestone, i) =>
    milestone.invoiceTrigger === "on_due_date" && !milestone.dueOn
      ? [
          {
            path: `schedule.milestones.${i}.dueOn`,
            message: "Required when invoiceTrigger is on_due_date",
          },
        ]
      : [],
  );
  if (errors.length > 0) throw validationFailed(errors);
};

const scheduleProblems = (schedule: ScheduleInput): ProjectScheduleProblem[] => {
  try {
    return problemsOf(schedule);
  } catch (err) {
    if (!(err instanceof MoneyRangeError)) throw err;
    throw validationFailed([{ path: "schedule.milestones", message: err.message }]);
  }
};

const assertNoProblems = (schedule: ScheduleInput): void => {
  const problems = scheduleProblems(schedule);
  if (problems.length > 0) {
    throw new AppException(ProjectsErrors.PROJECT_SCHEDULE_INVALID, { extensions: { problems } });
  }
};

const assertSchedule = (schedule: CreateSchedule): void => {
  assertDueDates(schedule);
  assertNoProblems(schedule);
};

const TERM_FIELDS = ["clientId", "currency", "taxRateBps"] as const;

const assertTermsEditable = (
  project: ProjectRow,
  milestones: readonly MilestoneRow[],
  body: UpdateProjectRequest,
): void => {
  const changesTerms = TERM_FIELDS.some(
    (field) => body[field] !== undefined && body[field] !== project[field],
  );
  if (!changesTerms) return;
  if (milestones.some(({ invoiceId }) => invoiceId !== null)) {
    throw new AppException(ProjectsErrors.PROJECT_MILESTONE_INVOICED);
  }
  if (milestones.some(({ status }) => status === "completed")) {
    throw new AppException(ProjectsErrors.PROJECT_MILESTONE_LOCKED);
  }
};

const assertProjectActive = ({ status }: ProjectRow): void => {
  if (status !== "active") {
    throw new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
      detail: `The project is ${status}. Its milestones can only be changed while it is active.`,
    });
  }
};

const projectHasInvoice = () =>
  new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
    detail: "A project with an invoice can't be deleted. Archive it instead.",
  });

const MILESTONE_ACTIVITY = {
  complete: "milestone.completed",
  reopen: "milestone.reopened",
} as const satisfies Record<MilestoneAction, string>;

type LifecycleAction = Exclude<ProjectAction, "edit" | "delete">;

const NO_OP_STATUSES: Readonly<Record<LifecycleAction, readonly ProjectStatus[]>> = {
  complete: ["completed"],
  reopen: ["active"],
  archive: ["archived"],
  restore: ["active", "completed"],
};

const PROJECT_ACTIVITY = {
  complete: "project.completed",
  reopen: "project.reopened",
  archive: "project.archived",
  restore: "project.restored",
} as const satisfies Record<LifecycleAction, string>;

const PROJECT_LOG = {
  complete: "Project completed",
  reopen: "Project reopened",
  archive: "Project archived",
  restore: "Project restored",
} as const satisfies Record<LifecycleAction, string>;

const transitionPatch = (
  action: LifecycleAction,
  { completedAt }: ProjectRow,
  now: Date,
): ProjectTransitionPatch => {
  switch (action) {
    case "complete":
      return { status: "completed", completedAt: now };
    case "reopen":
      return { status: "active", completedAt: null };
    case "archive":
      return { status: "archived", archivedAt: now };
    case "restore":
      return { status: restoreTarget(completedAt), archivedAt: null };
  }
};

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly projectsRepository: ProjectsRepository,
    private readonly clientsService: ClientsService,
    private readonly contractsService: ContractsService,
    private readonly activityRecorder: ActivityRecorder,
    private readonly events: DomainEvents,
    private readonly clock: Clock,
  ) {}

  async create(ownerId: string, body: CreateProjectRequest): Promise<ProjectDetail> {
    const detail = await this.db.transaction(async (tx) => {
      await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      assertSchedule(body.schedule);
      const created = await this.insertWithMilestones(
        tx,
        {
          ownerId,
          clientId: body.clientId,
          contractId: null,
          title: body.title,
          description: body.description || null,
          currency: body.currency,
          billingType: body.schedule.billingType,
          totalAmount: body.schedule.totalAmount,
          taxRateBps: body.taxRateBps,
        },
        toMilestoneItems(body.schedule.milestones),
      );
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "project",
        subjectId: created.project.id,
        action: "project.created",
        actor: "owner",
      });
      return created;
    });
    this.logger.log("Project created", { projectId: detail.project.id, ownerId });
    return detail;
  }

  async createFromContract(ownerId: string, contractId: string): Promise<ProjectRow> {
    const existing = await this.projectsRepository.findByContractIdForOwner(ownerId, contractId);
    if (existing) return existing;
    try {
      return await this.db.transaction(async (tx) => {
        const contract = await this.contractsService.getSignedSnapshot(ownerId, contractId, tx);
        assertNoProblems(contract);
        const { project } = await this.insertWithMilestones(
          tx,
          {
            ownerId,
            clientId: contract.clientId,
            contractId,
            title: contract.title,
            description: null,
            currency: contract.currency,
            billingType: contract.billingType,
            totalAmount: contract.totalAmount,
            taxRateBps: contract.taxRateBps,
          },
          contract.milestones,
        );
        await this.activityRecorder.record(tx, {
          ownerId,
          subjectType: "project",
          subjectId: project.id,
          action: "project.created_from_contract",
          actor: "system",
        });
        return project;
      });
    } catch (err) {
      if (!isUniqueViolation(err, "projects_contract_id_key")) throw err;
      const winner = await this.projectsRepository.findByContractIdForOwner(ownerId, contractId);
      if (!winner) throw err;
      return winner;
    }
  }

  async get(ownerId: string, id: string): Promise<ProjectDetail> {
    const project = await this.projectsRepository.findByIdForOwner(ownerId, id);
    if (!project) throw projectNotFound();
    const milestones = await this.projectsRepository.findMilestonesForOwner(ownerId, id);
    return { project, milestones };
  }

  async list(ownerId: string, query: ListProjectsQuery): Promise<Page<ProjectListRow>> {
    const { sort, limit, cursor } = query;
    const after = cursor === undefined ? undefined : decodeCursor(cursor, sort, null);
    const rows = await this.projectsRepository.listForOwner(ownerId, {
      status: query.status,
      clientId: query.clientId,
      contractId: query.contractId,
      q: query.q,
      sort,
      limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    if (rows.length === 0) return { data: [], nextCursor: null };
    const page = toPage(rows, limit, (last) => encodeCursor(sort, { id: last.id }));

    const [names, progressRows] = await Promise.all([
      this.clientsService.getDisplayNamesForOwner(
        ownerId,
        page.data.map((row) => row.clientId),
      ),
      this.projectsRepository.findProgressForOwner(
        ownerId,
        page.data.map((row) => row.id),
      ),
    ]);
    const progress = new Map(progressRows.map(({ projectId, ...rest }) => [projectId, rest]));
    return {
      data: page.data.map((row) => ({
        ...row,
        clientName: names.get(row.clientId) ?? "",
        progress: progress.get(row.id) ?? progressOf([]),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async activity(
    ownerId: string,
    id: string,
    query: ActivityQuery,
  ): Promise<Page<ActivityEventRow>> {
    const project = await this.projectsRepository.findByIdForOwner(ownerId, id);
    if (!project) throw projectNotFound();
    return this.activityRecorder.listForSubjectForOwner(ownerId, "project", id, query);
  }

  async update(ownerId: string, id: string, body: UpdateProjectRequest): Promise<ProjectDetail> {
    return this.db.transaction(async (tx) => {
      const current = await this.projectsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw projectNotFound();
      assertTransition(current.status, "edit");
      if (
        current.contractId !== null &&
        (body.schedule !== undefined || TERM_FIELDS.some((field) => body[field] !== undefined))
      ) {
        throw new AppException(ProjectsErrors.PROJECT_SCHEDULE_LOCKED);
      }

      const milestones = await this.projectsRepository.findMilestonesForOwner(ownerId, id, tx);
      assertTermsEditable(current, milestones, body);
      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      }
      if (body.schedule) {
        const diff = diffSchedule(milestones, body.schedule.milestones);
        assertSchedule(body.schedule);
        await this.applyScheduleDiff(tx, ownerId, id, diff);
      }

      const project = await this.projectsRepository.updateActiveForOwner(
        tx,
        ownerId,
        id,
        toProjectPatch(body),
      );
      if (!project) throw projectNotFound();
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "project",
        subjectId: id,
        action: "project.updated",
        actor: "owner",
      });
      return {
        project,
        milestones: body.schedule
          ? await this.projectsRepository.findMilestonesForOwner(ownerId, id, tx)
          : milestones,
      };
    });
  }

  async delete(ownerId: string, id: string): Promise<void> {
    try {
      await this.db.transaction((tx) => this.deleteLocked(tx, ownerId, id));
    } catch (err) {
      // A voided invoice is unlinked from its milestone but still points to the project.
      if (isForeignKeyViolation(err, "invoices_project_id_projects_id_fkey")) {
        throw projectHasInvoice();
      }
      throw err;
    }
    this.logger.log("Project deleted", { projectId: id, ownerId });
  }

  async complete(ownerId: string, id: string): Promise<ProjectDetail> {
    return this.transition(ownerId, id, "complete");
  }

  async reopen(ownerId: string, id: string): Promise<ProjectDetail> {
    return this.transition(ownerId, id, "reopen");
  }

  async archive(ownerId: string, id: string): Promise<ProjectDetail> {
    return this.transition(ownerId, id, "archive");
  }

  async restore(ownerId: string, id: string): Promise<ProjectDetail> {
    return this.transition(ownerId, id, "restore");
  }

  async completeMilestone(ownerId: string, milestoneId: string): Promise<MilestoneRow> {
    return this.transitionMilestone(ownerId, milestoneId, "complete");
  }

  async reopenMilestone(ownerId: string, milestoneId: string): Promise<MilestoneRow> {
    return this.transitionMilestone(ownerId, milestoneId, "reopen");
  }

  async lockMilestoneForBilling(
    tx: DbExecutor,
    ownerId: string,
    milestoneId: string,
  ): Promise<LockedMilestone> {
    return this.lockMilestone(tx, ownerId, milestoneId);
  }

  async lockForBilling(tx: DbExecutor, ownerId: string, projectId: string): Promise<ProjectRow> {
    const project = await this.projectsRepository.lockForOwner(tx, ownerId, projectId);
    if (!project) throw projectNotFound();
    return project;
  }

  async linkInvoice(
    tx: DbExecutor,
    ownerId: string,
    milestoneId: string,
    invoiceId: string,
  ): Promise<void> {
    const linked = await this.projectsRepository.linkInvoiceForOwner(
      tx,
      ownerId,
      milestoneId,
      invoiceId,
      this.clock.now(),
    );
    if (linked) return;
    const current = await this.projectsRepository.findMilestoneByIdForOwner(
      ownerId,
      milestoneId,
      tx,
    );
    if (!current) throw milestoneNotFound();
    throw new AppException(ProjectsErrors.PROJECT_MILESTONE_INVOICED);
  }

  async unlinkInvoice(tx: DbExecutor, ownerId: string, invoiceId: string): Promise<void> {
    await this.projectsRepository.unlinkInvoiceForOwner(tx, ownerId, invoiceId);
  }

  async getMilestoneIdsByInvoice(
    ownerId: string,
    invoiceIds: readonly string[],
  ): Promise<Map<string, string>> {
    const rows = await this.projectsRepository.findMilestoneIdsByInvoiceForOwner(
      ownerId,
      invoiceIds,
    );
    return new Map(
      rows.flatMap(({ id, invoiceId }) => (invoiceId === null ? [] : [[invoiceId, id] as const])),
    );
  }

  // system
  async listCompletedUnbilledForSystem(
    options: UnbilledPage & { completedBefore: Date },
  ): Promise<UnbilledMilestone[]> {
    return this.projectsRepository.findCompletedUnbilled(options);
  }

  // system
  async listDueUnbilledForSystem(
    options: UnbilledPage & { dueOnOrBefore: string },
  ): Promise<UnbilledMilestone[]> {
    return this.projectsRepository.findDueUnbilled(options);
  }

  private async deleteLocked(tx: DbExecutor, ownerId: string, id: string): Promise<void> {
    const current = await this.projectsRepository.lockForOwner(tx, ownerId, id);
    if (!current) throw projectNotFound();
    assertTransition(current.status, "delete");
    if (current.contractId !== null) {
      throw new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
        detail: "A project created from a contract can't be deleted. Archive it instead.",
      });
    }
    const milestones = await this.projectsRepository.findMilestonesForOwner(ownerId, id, tx);
    if (milestones.some(({ status }) => status === "completed")) {
      throw new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
        detail: "A project with a completed milestone can't be deleted. Archive it instead.",
      });
    }
    if (milestones.some(({ invoiceId }) => invoiceId !== null)) throw projectHasInvoice();
    await this.activityRecorder.deleteForSubjectForOwner(tx, ownerId, "project", id);
    await this.projectsRepository.deleteForOwner(tx, ownerId, id);
  }

  private async lockMilestone(
    tx: DbExecutor,
    ownerId: string,
    milestoneId: string,
  ): Promise<LockedMilestone> {
    const found = await this.projectsRepository.findMilestoneByIdForOwner(ownerId, milestoneId, tx);
    if (!found) throw milestoneNotFound();
    const project = await this.projectsRepository.lockForOwner(tx, ownerId, found.projectId);
    if (!project) throw milestoneNotFound();
    // A schedule edit may have changed or removed it while this waited for the lock.
    const milestone = await this.projectsRepository.findMilestoneByIdForOwner(
      ownerId,
      milestoneId,
      tx,
    );
    if (!milestone) throw milestoneNotFound();
    return { project, milestone };
  }

  private async transition(
    ownerId: string,
    id: string,
    action: LifecycleAction,
  ): Promise<ProjectDetail> {
    const { detail, changed } = await this.db.transaction(async (tx) => {
      const current = await this.projectsRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw projectNotFound();
      const milestones = await this.projectsRepository.findMilestonesForOwner(ownerId, id, tx);
      if (NO_OP_STATUSES[action].includes(current.status)) {
        return { detail: { project: current, milestones }, changed: false };
      }
      assertTransition(current.status, action);
      if (action === "complete" && milestones.some(({ status }) => status === "pending")) {
        throw new AppException(ProjectsErrors.PROJECT_MILESTONES_INCOMPLETE);
      }

      const project = await this.projectsRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        projectAllowedFrom(action),
        transitionPatch(action, current, this.clock.now()),
      );
      if (!project) throw projectNotFound();
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "project",
        subjectId: id,
        action: PROJECT_ACTIVITY[action],
        actor: "owner",
      });
      return { detail: { project, milestones }, changed: true };
    });
    if (changed) this.logger.log(PROJECT_LOG[action], { projectId: id, ownerId });
    return detail;
  }

  private async transitionMilestone(
    ownerId: string,
    milestoneId: string,
    action: MilestoneAction,
  ): Promise<MilestoneRow> {
    const target = targetOf(action);
    const { milestone, changed } = await this.db.transaction(async (tx) => {
      const { project, milestone: current } = await this.lockMilestone(tx, ownerId, milestoneId);
      if (current.status === target) return { milestone: current, changed: false };
      assertProjectActive(project);
      if (action === "reopen" && current.invoiceId !== null) {
        throw new AppException(ProjectsErrors.PROJECT_MILESTONE_INVOICED);
      }

      const updated = await this.projectsRepository.transitionMilestoneForOwner(
        tx,
        ownerId,
        milestoneId,
        allowedFrom(action),
        {
          status: target,
          completedAt: target === "completed" ? this.clock.now() : null,
          ...(action === "reopen" &&
            current.invoiceTrigger === "on_completion" && { autoInvoiceHandledAt: null }),
        },
      );
      if (!updated) throw milestoneNotFound();
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "project",
        subjectId: project.id,
        action: MILESTONE_ACTIVITY[action],
        actor: "owner",
        data: { milestoneId, position: updated.position },
      });
      if (action === "complete") {
        await this.events.add(tx, milestoneCompleted, {
          key: milestoneId,
          payload: { milestoneId, projectId: project.id, ownerId },
        });
      }
      return { milestone: updated, changed: true };
    });
    if (changed) {
      this.logger.log(action === "complete" ? "Milestone completed" : "Milestone reopened", {
        ownerId,
        projectId: milestone.projectId,
        milestoneId,
      });
    }
    return milestone;
  }

  private async applyScheduleDiff(
    tx: DbExecutor,
    ownerId: string,
    projectId: string,
    { remove, update, insert, repositions }: ScheduleDiff,
  ): Promise<void> {
    await this.projectsRepository.deleteMilestonesForOwner(tx, ownerId, projectId, remove);
    if (repositions) await this.projectsRepository.shiftMilestonesForOwner(tx, ownerId, projectId);
    for (const { id, ...item } of update) {
      await this.projectsRepository.updateMilestoneForOwner(tx, ownerId, projectId, id, item);
    }
    await this.projectsRepository.insertMilestones(
      tx,
      insert.map((item) => ({ ...item, ownerId, projectId })),
    );
  }

  private async insertWithMilestones(
    tx: DbExecutor,
    data: NewProject,
    items: readonly MilestoneItem[],
  ): Promise<ProjectDetail> {
    const project = await this.projectsRepository.insert(tx, data);
    const milestones = await this.projectsRepository.insertMilestones(
      tx,
      items.map((item) => ({ ...item, ownerId: project.ownerId, projectId: project.id })),
    );
    return { project, milestones };
  }
}
