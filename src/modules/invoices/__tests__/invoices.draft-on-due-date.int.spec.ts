import type { Job } from "bullmq";
import { type INestApplication, Logger } from "@nestjs/common";
import { asc, eq, isNotNull, sql } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import { milestones, type NewMilestoneRow } from "@/modules/projects/projects.tables.js";
import { UsersService } from "@/modules/users/users.service.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import type { InvoicePdfService } from "../invoice-pdf.service.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertArchivedProject, insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { createInvoicesWorkerTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { DRAFT_BATCH_SIZE, InvoicesMaintenanceService } from "../invoices-maintenance.service.js";
import { InvoicingMaintenanceProcessor } from "../invoices.processors.js";
import { InvoicesService } from "../invoices.service.js";
import { invoices } from "../invoices.tables.js";

const NOW = new Date("2027-01-04T12:10:00.000Z");
const TODAY = "2027-01-04";
const TOMORROW = "2027-01-05";

// TRD §9 rows 8, 10, 11, 12
describe("InvoicesMaintenanceService.draftDueMilestones", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let maintenance: InvoicesMaintenanceService;
  let service: InvoicesService;
  let projectsService: ProjectsService;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app, clock } = await createInvoicesWorkerTestApp(db));
    maintenance = app.get(InvoicesMaintenanceService, { strict: false });
    service = app.get(InvoicesService, { strict: false });
    projectsService = app.get(ProjectsService, { strict: false });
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
  const due = (overrides: Partial<Item> = {}): Item => ({
    position: 0,
    title: "Deposit",
    amount: 100000,
    invoiceTrigger: "on_due_date",
    dueOn: TODAY,
    ...overrides,
  });
  const insertMilestone = async (overrides: Partial<Item> = {}, insert = insertProject) => {
    const { milestones: rows } = await insert(db, owner.id, client.id, {
      milestones: [due(overrides)],
    });
    return rows[0]!;
  };
  const setTimezone = (timezone: string) =>
    db.update(users).set({ timezone }).where(eq(users.id, owner.id));
  const invoicedIds = async () => {
    const rows = await db
      .select({ id: milestones.id })
      .from(milestones)
      .where(isNotNull(milestones.invoiceId))
      .orderBy(asc(milestones.id));
    return rows.map(({ id }) => id);
  };
  const outboxMessages = async () => {
    const { rows } = await db.execute<{ topic: string; key: string }>(
      sql`select topic, key from nest_outbox.messages`,
    );
    return rows;
  };

  it("drafts due milestones, completed or not, once, with one event each", async () => {
    const pending = await insertMilestone();
    const completed = await insertMilestone({ status: "completed", completedAt: NOW });
    const missed = await insertMilestone({ dueOn: "2027-01-01" });

    expect(await maintenance.draftDueMilestones()).toBe(3);
    expect(await maintenance.draftDueMilestones()).toBe(0);

    expect(await invoicedIds()).toEqual([pending.id, completed.id, missed.id].sort());
    const drafts = await db.select().from(invoices);
    expect(drafts.map(({ status }) => status)).toEqual(["draft", "draft", "draft"]);
    const messages = await outboxMessages();
    expect(messages.map(({ topic }) => topic)).toEqual(Array(3).fill("invoice.drafted"));
    expect(messages.map(({ key }) => key).sort()).toEqual(drafts.map(({ id }) => id).sort());
  });

  it("skips milestones that are not due, handled or on_completion", async () => {
    await insertMilestone({ dueOn: TOMORROW });
    await insertMilestone({ autoInvoiceHandledAt: NOW });
    await insertMilestone({ invoiceTrigger: "on_completion" });

    expect(await maintenance.draftDueMilestones()).toBe(0);

    expect(await invoicedIds()).toEqual([]);
  });

  // §9 row 10
  it.each([
    ["America/New_York", "2027-01-05T04:59:00.000Z", "2027-01-05T05:00:00.000Z"],
    ["Pacific/Kiritimati", "2027-01-04T09:59:00.000Z", "2027-01-04T10:00:00.000Z"],
    ["Pacific/Pago_Pago", "2027-01-05T10:59:00.000Z", "2027-01-05T11:00:00.000Z"],
  ])("drafts from local midnight in %s", async (timezone, lastMinuteBefore, midnight) => {
    await setTimezone(timezone);
    const milestone = await insertMilestone({ dueOn: TOMORROW });

    clock.set(new Date(lastMinuteBefore));
    expect(await maintenance.draftDueMilestones()).toBe(0);

    clock.set(new Date(midnight));
    expect(await maintenance.draftDueMilestones()).toBe(1);
    expect(await invoicedIds()).toEqual([milestone.id]);
  });

  // §9 row 8
  it("doesn't draft again after the owner deletes the draft", async () => {
    await insertMilestone();
    await maintenance.draftDueMilestones();
    const [draft] = await db.select().from(invoices);
    await service.delete(owner.id, draft!.id);

    expect(await maintenance.draftDueMilestones()).toBe(0);

    expect(await db.select().from(invoices)).toEqual([]);
  });

  it("doesn't draft again after the owner voids the invoice", async () => {
    await insertMilestone();
    await maintenance.draftDueMilestones();
    const [draft] = await db.select().from(invoices);
    await service.send(owner.id, draft!.id);
    await service.voidInvoice(owner.id, draft!.id, {});

    expect(await maintenance.draftDueMilestones()).toBe(0);

    expect(await db.select().from(invoices)).toMatchObject([{ id: draft!.id, status: "void" }]);
  });

  // §9 row 11
  it("skips an archived project and drafts on the next run after a restore", async () => {
    const milestone = await insertMilestone({}, insertArchivedProject);
    expect(await maintenance.draftDueMilestones()).toBe(0);

    clock.set(new Date("2027-01-10T12:10:00.000Z"));
    await projectsService.restore(owner.id, milestone.projectId);

    expect(await maintenance.draftDueMilestones()).toBe(1);
    expect(await invoicedIds()).toEqual([milestone.id]);
  });

  it("reads past a full page of milestones not yet due, one timezone read per owner", async () => {
    const perProject = 100;
    for (let left = DRAFT_BATCH_SIZE; left > 0; left -= perProject) {
      await insertProject(db, owner.id, client.id, {
        milestones: Array.from({ length: perProject }, (_, position) =>
          due({ position, dueOn: TOMORROW }),
        ),
      });
    }
    const last = await insertMilestone({ id: "ffffffff-ffff-7fff-bfff-ffffffffffff" });
    const list = vi.spyOn(projectsService, "listDueUnbilledForSystem");
    const draft = vi.spyOn(service, "draftForMilestone").mockResolvedValue(null);
    const timezone = vi.spyOn(app.get(UsersService, { strict: false }), "getTimezone");

    await maintenance.draftDueMilestones();

    expect(list).toHaveBeenCalledTimes(2);
    expect(timezone).toHaveBeenCalledTimes(1);
    expect(draft.mock.calls).toEqual([[owner.id, last.id, "on_due_date"]]);
  }, 60_000);

  // §9 row 12
  it("logs a permanent failure without its title, drafts the rest and succeeds", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const broken = await insertMilestone({ title: "Secret merger", amount: MAX_MINOR_AMOUNT });
    const healthy = await insertMilestone();

    expect(await maintenance.draftDueMilestones()).toBe(1);

    expect(await invoicedIds()).toEqual([healthy.id]);
    expect(warn).toHaveBeenCalledWith("Invoice not drafted from due milestone", {
      ownerId: owner.id,
      milestoneId: broken.id,
      permanent: true,
      code: "VALIDATION_FAILED",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Secret merger");
  });

  it("drafts the rest and then throws when a timezone can't be read, so the job retries", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    await insertMilestone();
    await insertMilestone();
    vi.spyOn(app.get(UsersService, { strict: false }), "getTimezone").mockRejectedValueOnce(
      new Error("Connection reset"),
    );

    await expect(maintenance.draftDueMilestones()).rejects.toThrow(
      "1 due milestones failed to be invoiced",
    );
    expect(await invoicedIds()).toHaveLength(1);

    expect(await maintenance.draftDueMilestones()).toBe(1);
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

    expect(await maintenance.draftDueMilestones(controller.signal)).toBe(1);

    expect(await invoicedIds()).toHaveLength(1);
  });

  it("runs from the draft-due-milestones job", async () => {
    const milestone = await insertMilestone();
    const processor = new InvoicingMaintenanceProcessor(
      maintenance,
      {} as InvoicePdfService,
      clock,
    );
    Object.assign(processor, {
      completedJobs: {
        has: vi.fn().mockResolvedValue(false),
        mark: vi.fn(),
      } as unknown as CompletedJobs,
    });

    await processor.process({
      name: "draft-due-milestones",
      data: {},
      opts: {},
    } as unknown as Job);

    expect(await invoicedIds()).toEqual([milestone.id]);
  });
});
