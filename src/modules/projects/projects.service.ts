import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { FieldError } from "@/core/http/index.js";
import { MoneyRangeError } from "@/core/money/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { type ProjectScheduleProblem, problemsOf } from "./domain/milestone-schedule.js";
import { ProjectsErrors } from "./projects.errors.js";
import { type MilestoneItem, type ProjectDetail, toMilestoneItems } from "./projects.mapper.js";
import { type NewProject, ProjectsRepository } from "./projects.repository.js";
import type { CreateProjectRequest, CreateSchedule } from "./projects.schemas.js";

const projectNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Project not found." });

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

const scheduleProblems = (schedule: CreateSchedule): ProjectScheduleProblem[] => {
  try {
    return problemsOf(schedule);
  } catch (err) {
    if (!(err instanceof MoneyRangeError)) throw err;
    throw validationFailed([{ path: "schedule.milestones", message: err.message }]);
  }
};

const assertSchedule = (schedule: CreateSchedule): void => {
  assertDueDates(schedule);
  const problems = scheduleProblems(schedule);
  if (problems.length > 0) {
    throw new AppException(ProjectsErrors.PROJECT_SCHEDULE_INVALID, { extensions: { problems } });
  }
};

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly projectsRepository: ProjectsRepository,
    private readonly clientsService: ClientsService,
    private readonly activityRecorder: ActivityRecorder,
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

  async get(ownerId: string, id: string): Promise<ProjectDetail> {
    const project = await this.projectsRepository.findByIdForOwner(ownerId, id);
    if (!project) throw projectNotFound();
    const milestones = await this.projectsRepository.findMilestonesForOwner(ownerId, id);
    return { project, milestones };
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
