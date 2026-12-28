import type { Job } from "bullmq";
import { asc, eq, isNotNull } from "drizzle-orm";
import { type INestApplication, Logger, Module } from "@nestjs/common";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import { milestones, type NewMilestoneRow } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertArchivedProject, insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { TestInvoicesModule } from "../../../../test/helpers/invoices-app.js";
import { TestProjectsModule } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import {
  DRAFT_BATCH_SIZE,
  DRAFT_GRACE_MS,
  InvoicesMaintenanceService,
} from "../invoices-maintenance.service.js";
import { InvoicingMaintenanceProcessor } from "../invoices.processors.js";
import { InvoicesService } from "../invoices.service.js";
import { invoices } from "../invoices.tables.js";

const NOW = new Date("2027-01-04T10:40:00.000Z");
const before = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR_MS = 60 * 60_000;

@Module({
  imports: [TestInvoicesModule, TestProjectsModule],
  providers: [InvoicesMaintenanceService],
})
class TestInvoicesMaintenanceModule {}

// TRD §9 rows 7, 8, 11, 12
describe("InvoicesMaintenanceService.draftCompletedMilestones", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let maintenance: InvoicesMaintenanceService;
  let service: InvoicesService;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app, clock } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
        TestInvoicesMaintenanceModule,
      ],
    }));
    maintenance = app.get(InvoicesMaintenanceService, { strict: false });
    service = app.get(InvoicesService, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    clock.set(NOW);
    owner = await insertUser(db);
    client = await insertClient(db, owner.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  type Item = Omit<NewMilestoneRow, "ownerId" | "projectId">;
  const completed = (overrides: Partial<Item> = {}): Item => ({
    position: 0,
    title: "Delivery",
    amount: 100000,
    invoiceTrigger: "on_completion",
    status: "completed",
    completedAt: before(HOUR_MS),
    ...overrides,
  });
  const insertMilestone = async (overrides: Partial<Item> = {}, insert = insertProject) => {
    const { milestones: rows } = await insert(db, owner.id, client.id, {
      milestones: [completed(overrides)],
    });
    return rows[0]!;
  };
  const invoicedIds = async () => {
    const rows = await db
      .select({ id: milestones.id })
      .from(milestones)
      .where(isNotNull(milestones.invoiceId))
      .orderBy(asc(milestones.id));
    return rows.map(({ id }) => id);
  };

  // §9 row 7
  it("drafts each owner's completed milestones, and nothing on a second run", async () => {
    const mine = await insertMilestone();
    const otherOwner = await insertUser(db);
    const otherClient = await insertClient(db, otherOwner.id);
    const { milestones: theirs } = await insertProject(db, otherOwner.id, otherClient.id, {
      milestones: [completed()],
    });

    expect(await maintenance.draftCompletedMilestones()).toBe(2);
    expect(await maintenance.draftCompletedMilestones()).toBe(0);

    expect(await invoicedIds()).toEqual([mine.id, theirs[0]!.id].sort());
    const rows = await db.select().from(invoices);
    expect(rows.map(({ ownerId }) => ownerId).sort()).toEqual([owner.id, otherOwner.id].sort());
  });

  it("skips new, pending, handled, due-date and archived-project milestones", async () => {
    const ready = await insertMilestone({ completedAt: before(DRAFT_GRACE_MS + 1) });
    await insertMilestone({ completedAt: before(DRAFT_GRACE_MS) });
    await insertMilestone({ status: "pending", completedAt: null });
    await insertMilestone({ autoInvoiceHandledAt: before(HOUR_MS) });
    await insertMilestone({ invoiceTrigger: "on_due_date", dueOn: "2027-01-01" });
    await insertMilestone({}, insertArchivedProject);

    expect(await maintenance.draftCompletedMilestones()).toBe(1);

    expect(await invoicedIds()).toEqual([ready.id]);
  });

  // §9 row 8
  it("doesn't draft again after the owner deletes the draft", async () => {
    await insertMilestone();
    await maintenance.draftCompletedMilestones();
    const [draft] = await db.select().from(invoices);
    await service.delete(owner.id, draft!.id);

    expect(await maintenance.draftCompletedMilestones()).toBe(0);

    expect(await db.select().from(invoices)).toEqual([]);
  });

  it(`drafts ${DRAFT_BATCH_SIZE + 1} invoices over two pages`, async () => {
    const perProject = 100;
    for (let left = DRAFT_BATCH_SIZE + 1; left > 0; left -= perProject) {
      await insertProject(db, owner.id, client.id, {
        milestones: Array.from({ length: Math.min(left, perProject) }, (_, position) =>
          completed({ position }),
        ),
      });
    }
    const list = vi.spyOn(
      app.get(ProjectsService, { strict: false }),
      "listCompletedUnbilledForSystem",
    );

    expect(await maintenance.draftCompletedMilestones()).toBe(DRAFT_BATCH_SIZE + 1);

    expect(list).toHaveBeenCalledTimes(2);
    expect(await invoicedIds()).toHaveLength(DRAFT_BATCH_SIZE + 1);
  }, 60_000);

  // §9 row 12
  describe("when a milestone fails", () => {
    it("logs a permanent failure without its title, drafts the rest and succeeds", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const broken = await insertMilestone({ title: "Secret merger", amount: MAX_MINOR_AMOUNT });
      const healthy = await insertMilestone();

      expect(await maintenance.draftCompletedMilestones()).toBe(1);

      expect(await invoicedIds()).toEqual([healthy.id]);
      expect(warn).toHaveBeenCalledWith("Invoice not drafted from completed milestone", {
        ownerId: owner.id,
        milestoneId: broken.id,
        permanent: true,
        code: "VALIDATION_FAILED",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Secret merger");
    });

    it("drafts the rest and then throws after a passing failure, so the job retries", async () => {
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      await insertMilestone();
      await insertMilestone();
      vi.spyOn(service, "draftForMilestone").mockRejectedValueOnce(new Error("Connection reset"));

      await expect(maintenance.draftCompletedMilestones()).rejects.toThrow(
        "1 completed milestones failed to be invoiced",
      );
      expect(await invoicedIds()).toHaveLength(1);

      expect(await maintenance.draftCompletedMilestones()).toBe(1);
      expect(await invoicedIds()).toHaveLength(2);
    });
  });

  it("stops between milestones when the job is aborted", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await insertMilestone();
    await insertMilestone();
    const controller = new AbortController();
    const draft = service.draftForMilestone.bind(service);
    vi.spyOn(service, "draftForMilestone").mockImplementationOnce(async (...args) => {
      const invoice = await draft(...args);
      controller.abort();
      return invoice;
    });

    expect(await maintenance.draftCompletedMilestones(controller.signal)).toBe(1);

    expect(await invoicedIds()).toHaveLength(1);
  });

  it("runs from the draft-completed-milestones job", async () => {
    const milestone = await insertMilestone();
    const processor = new InvoicingMaintenanceProcessor(maintenance);
    Object.assign(processor, {
      completedJobs: {
        has: vi.fn().mockResolvedValue(false),
        mark: vi.fn(),
      } as unknown as CompletedJobs,
    });

    await processor.process({
      name: "draft-completed-milestones",
      data: {},
      opts: {},
    } as unknown as Job);

    const [row] = await db.select().from(milestones).where(eq(milestones.id, milestone.id));
    expect(row!.invoiceId).not.toBeNull();
  });
});
