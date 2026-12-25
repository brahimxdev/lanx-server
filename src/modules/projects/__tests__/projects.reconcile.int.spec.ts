import { createHash } from "node:crypto";
import type { Job } from "bullmq";
import { asc, eq } from "drizzle-orm";
import { type INestApplication, Logger, Module } from "@nestjs/common";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { type NewContractRow, contracts } from "@/modules/contracts/contracts.tables.js";
import { FilesService } from "@/modules/files/files.service.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSentContract, insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import {
  ProjectsMaintenanceService,
  RECONCILE_BATCH_SIZE,
  RECONCILE_GRACE_MS,
} from "../projects-maintenance.service.js";
import { ProjectsMaintenanceProcessor } from "../projects.processors.js";
import { ProjectsRepository } from "../projects.repository.js";
import { ProjectsService } from "../projects.service.js";
import { milestones, projects } from "../projects.tables.js";

const NOW = new Date("2026-12-26T10:20:00.000Z");
const minutesBefore = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

@Module({
  imports: [ClientsModule, ProposalsModule, UsersModule],
  providers: [
    ContractsRepository,
    ContractsService,
    ProjectsRepository,
    ProjectsService,
    ProjectsMaintenanceService,
    { provide: FilesService, useValue: {} },
  ],
})
class TestProjectsMaintenanceModule {}

// TRD §9 rows 5, 8, 9
describe("ProjectsMaintenanceService.reconcileContracts", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let maintenance: ProjectsMaintenanceService;
  let service: ProjectsService;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app, clock } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
        TestProjectsMaintenanceModule,
      ],
    }));
    maintenance = app.get(ProjectsMaintenanceService, { strict: false });
    service = app.get(ProjectsService, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock.set(NOW);
    owner = await insertVerifiedUser(db);
    client = await insertClient(db, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const signed = async (overrides: Partial<NewContractRow> & { signedAt?: Date } = {}) => {
    const { contract } = await insertSignedContract(db, owner.id, client.id, {
      signedAt: minutesBefore(60),
      ...overrides,
    });
    return contract;
  };

  const contractIdsWithProject = async () => {
    const rows = await db
      .select({ contractId: projects.contractId })
      .from(projects)
      .orderBy(asc(projects.contractId));
    return rows.map(({ contractId }) => contractId);
  };

  it("creates the project and milestones of each owner's signed contract", async () => {
    const contract = await signed();
    const otherOwner = await insertVerifiedUser(db);
    const otherClient = await insertClient(db, otherOwner.id);
    const { contract: other } = await insertSignedContract(db, otherOwner.id, otherClient.id, {
      signedAt: minutesBefore(60),
    });

    expect(await maintenance.reconcileContracts()).toBe(2);

    const rows = await db.select().from(projects).orderBy(asc(projects.contractId));
    expect(rows).toEqual([
      expect.objectContaining({ contractId: contract.id, ownerId: owner.id, status: "active" }),
      expect.objectContaining({ contractId: other.id, ownerId: otherOwner.id, status: "active" }),
    ]);
    expect(await db.select().from(milestones)).toHaveLength(4);
    expect(await db.select().from(activityEvents)).toEqual([
      expect.objectContaining({ action: "project.created_from_contract", actor: "system" }),
      expect.objectContaining({ action: "project.created_from_contract", actor: "system" }),
    ]);
  });

  it(`creates ${RECONCILE_BATCH_SIZE + 1} projects over two pages`, async () => {
    const { id: _id, number: _number, publicTokenHash: _hash, ...template } = await signed();
    await db.insert(contracts).values(
      Array.from({ length: RECONCILE_BATCH_SIZE }, (_, i) => ({
        ...template,
        number: `BULK-${i}`,
        publicTokenHash: createHash("sha256").update(`bulk-${i}`).digest("hex"),
      })),
    );
    const list = vi.spyOn(app.get(ContractsService, { strict: false }), "listSignedForSystem");

    expect(await maintenance.reconcileContracts()).toBe(RECONCILE_BATCH_SIZE + 1);

    expect(list).toHaveBeenCalledTimes(2);
    expect(new Set(await contractIdsWithProject()).size).toBe(RECONCILE_BATCH_SIZE + 1);
  }, 60_000);

  it("skips contracts inside the grace period and unsigned ones", async () => {
    await signed({ signedAt: minutesBefore(14) });
    await signed({ signedAt: new Date(NOW.getTime() - RECONCILE_GRACE_MS) });
    const due = await signed({ signedAt: new Date(NOW.getTime() - RECONCILE_GRACE_MS - 1) });
    await insertSentContract(db, owner.id, client.id);

    expect(await maintenance.reconcileContracts()).toBe(1);

    expect(await contractIdsWithProject()).toEqual([due.id]);
  });

  it("leaves existing projects alone, and changes nothing on a second run", async () => {
    const contract = await signed();
    const { project } = await insertProject(db, owner.id, client.id, {
      contractId: contract.id,
      title: "Renamed by the owner",
    });
    await signed();

    expect(await maintenance.reconcileContracts()).toBe(1);
    expect(await maintenance.reconcileContracts()).toBe(0);

    expect(await db.select().from(projects).where(eq(projects.id, project.id))).toEqual([project]);
    expect(await contractIdsWithProject()).toHaveLength(2);
  });

  // §9 row 9
  describe("when a contract fails", () => {
    it("logs a permanent failure, creates the rest and succeeds", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const broken = await signed({ totalAmount: 1 });
      const healthy = await signed();

      expect(await maintenance.reconcileContracts()).toBe(1);

      expect(await contractIdsWithProject()).toEqual([healthy.id]);
      expect(warn).toHaveBeenCalledWith("Project not created from signed contract", {
        ownerId: owner.id,
        contractId: broken.id,
        permanent: true,
        code: "PROJECT_SCHEDULE_INVALID",
      });
    });

    it("creates the rest and then throws after a passing failure, so the job retries", async () => {
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const first = await signed();
      const second = await signed();
      vi.spyOn(service, "createFromContract").mockRejectedValueOnce(new Error("Connection reset"));

      await expect(maintenance.reconcileContracts()).rejects.toThrow(
        "1 signed contracts failed to become projects",
      );
      expect(await contractIdsWithProject()).toEqual([second.id]);

      expect(await maintenance.reconcileContracts()).toBe(1);
      expect(await contractIdsWithProject()).toEqual([first.id, second.id]);
    });

    it("keeps the contract's title out of the log when the database refuses the write", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const contract = await signed({ title: "Secret merger" });
      await db
        .update(contracts)
        .set({ milestoneSchedule: contract.milestoneSchedule.map((m) => ({ ...m, position: 0 })) })
        .where(eq(contracts.id, contract.id));

      await expect(maintenance.reconcileContracts()).rejects.toThrow();

      expect(warn).toHaveBeenCalledWith(
        "Project not created from signed contract",
        expect.objectContaining({ contractId: contract.id, permanent: false, code: "23505" }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Secret merger");
    });
  });

  it("stops between contracts when the job is aborted", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const first = await signed();
    await signed();
    const controller = new AbortController();
    const create = service.createFromContract.bind(service);
    vi.spyOn(service, "createFromContract").mockImplementationOnce(async (...args) => {
      const project = await create(...args);
      controller.abort();
      return project;
    });

    expect(await maintenance.reconcileContracts(controller.signal)).toBe(1);

    expect(await contractIdsWithProject()).toEqual([first.id]);
  });

  it("runs from the reconcile-contracts job", async () => {
    const contract = await signed();
    const processor = new ProjectsMaintenanceProcessor(maintenance);
    Object.assign(processor, {
      completedJobs: {
        has: vi.fn().mockResolvedValue(false),
        mark: vi.fn(),
      } as unknown as CompletedJobs,
    });

    await processor.process({ name: "reconcile-contracts", data: {}, opts: {} } as unknown as Job);

    expect(await contractIdsWithProject()).toEqual([contract.id]);
  });
});
