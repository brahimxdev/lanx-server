import { randomUUID } from "node:crypto";
import { type INestApplication, Logger, Module } from "@nestjs/common";
import { OutboxDeadLetters, OutboxRelay } from "@nestjs/outbox";
import { eq, sql } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityModule, activityEvents } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import { milestones, projects } from "@/modules/projects/projects.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { createAuthTestApp } from "../../../../test/helpers/auth-app.js";
import { TestInvoicesModule } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { InvoicesHandlers } from "../invoices.handlers.js";
import { InvoicesService } from "../invoices.service.js";
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");

@Module({ imports: [TestInvoicesModule], providers: [InvoicesHandlers] })
class TestInvoicesWorkerModule {}

// TRD §9 rows 5, 6, 8, 11, 29, 41
describe("invoices.draft-from-milestone", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let relay: OutboxRelay;
  let service: InvoicesService;
  let projectsService: ProjectsService;
  let handlers: InvoicesHandlers;
  let owner: UserRow;
  let client: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app, clock } = await createAuthTestApp(db, {
      imports: [
        NumberingModule,
        ActivityModule,
        OutboxCoreModule.forRoot("api"),
        TestInvoicesWorkerModule,
      ],
    }));
    relay = app.get(OutboxRelay);
    service = app.get(InvoicesService, { strict: false });
    projectsService = app.get(ProjectsService, { strict: false });
    handlers = app.get(InvoicesHandlers, { strict: false });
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

  const insertActive = async (overrides: Parameters<typeof insertProject>[3] = {}) => {
    const { project, milestones: rows } = await insertProject(db, owner.id, client.id, overrides);
    return { project, deposit: rows[0]!, delivery: rows[1]! };
  };
  const complete = (id: string) => projectsService.completeMilestone(owner.id, id);
  const reopen = (id: string) => projectsService.reopenMilestone(owner.id, id);
  const allInvoices = () => db.select().from(invoices);
  const reload = async (id: string) => {
    const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
    return row;
  };
  const invoiceActivity = () =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectType, "invoice"));

  it("drafts the invoice by the system when the relay runs", async () => {
    const { project, delivery } = await insertActive();
    await complete(delivery.id);
    expect(await allInvoices()).toEqual([]);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    const [invoice, ...rest] = await allInvoices();
    expect(rest).toEqual([]);
    expect(invoice).toMatchObject({
      ownerId: owner.id,
      clientId: client.id,
      projectId: project.id,
      number: "INV-0001",
      status: "draft",
      subtotal: 100000,
      tax: 7500,
      total: 107500,
    });
    expect(await db.select().from(invoiceLineItems)).toEqual([
      expect.objectContaining({ kind: "milestone", description: "Delivery", amount: 100000 }),
    ]);
    expect(await reload(delivery.id)).toMatchObject({
      invoiceId: invoice!.id,
      autoInvoiceHandledAt: NOW,
    });
    expect(await invoiceActivity()).toEqual([
      expect.objectContaining({
        action: "invoice.created",
        actor: "system",
        subjectId: invoice!.id,
        data: { milestoneId: delivery.id },
      }),
    ]);
    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic from nest_outbox.messages`,
    );
    expect(rows).toEqual([]);
  });

  // §9 row 5
  it("keeps one draft under redelivery and concurrent deliveries", async () => {
    const { project, delivery } = await insertActive();
    await complete(delivery.id);
    const raw = { milestoneId: delivery.id, projectId: project.id, ownerId: owner.id };

    await Promise.all([handlers.onMilestoneCompleted(raw), handlers.onMilestoneCompleted(raw)]);
    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(await allInvoices()).toHaveLength(1);
    expect(await invoiceActivity()).toHaveLength(1);
  });

  it("drafts nothing for an on_due_date milestone", async () => {
    const { deposit } = await insertActive();
    const completed = await complete(deposit.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(await allInvoices()).toEqual([]);
    expect(await reload(deposit.id)).toEqual(completed);
  });

  // §9 row 6
  it("drafts nothing when the milestone was reopened before the relay runs", async () => {
    const { delivery } = await insertActive();
    await complete(delivery.id);
    await reopen(delivery.id);

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(await allInvoices()).toEqual([]);
  });

  // §9 row 8
  it("doesn't redraft a deleted draft until the milestone is reopened and completed", async () => {
    const { project, delivery } = await insertActive();
    await complete(delivery.id);
    await relay.runOnce();
    const [first] = await allInvoices();
    await service.delete(owner.id, first!.id);

    await handlers.onMilestoneCompleted({
      milestoneId: delivery.id,
      projectId: project.id,
      ownerId: owner.id,
    });
    expect(await allInvoices()).toEqual([]);

    await reopen(delivery.id);
    await complete(delivery.id);
    await relay.runOnce();
    expect(await allInvoices()).toEqual([
      expect.objectContaining({ projectId: project.id, number: "INV-0002" }),
    ]);
  });

  // §9 row 11
  it("skips an archived project, and leaves the milestone to a later run", async () => {
    const { project, delivery } = await insertActive();
    await complete(delivery.id);
    await db
      .update(projects)
      .set({ status: "archived", archivedAt: NOW })
      .where(eq(projects.id, project.id));

    expect(await relay.runOnce()).toMatchObject({ published: 1, deadLettered: 0 });

    expect(await allInvoices()).toEqual([]);
    expect(await reload(delivery.id)).toMatchObject({
      invoiceId: null,
      autoInvoiceHandledAt: null,
    });
  });

  it("returns null for a missing milestone and for another owner's", async () => {
    const { delivery } = await insertActive();
    await complete(delivery.id);
    const other = await insertUser(db);

    expect(await service.draftForMilestone(owner.id, randomUUID(), "on_completion")).toBeNull();
    expect(await service.draftForMilestone(other.id, delivery.id, "on_completion")).toBeNull();

    expect(await allInvoices()).toEqual([]);
  });

  it("drafts an on_due_date milestone from its date in the owner's timezone", async () => {
    await db.execute(sql`update users set timezone = 'America/New_York' where id = ${owner.id}`);
    const { deposit } = await insertActive();

    clock.set(new Date("2027-04-01T03:59:00.000Z"));
    expect(await service.draftForMilestone(owner.id, deposit.id, "on_due_date")).toBeNull();

    clock.set(new Date("2027-04-01T04:00:00.000Z"));
    expect(await service.draftForMilestone(owner.id, deposit.id, "on_due_date")).toMatchObject({
      status: "draft",
      subtotal: 90000,
    });
  });

  it("dead-letters the event when the total is out of range", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { delivery } = await insertActive({
      milestones: [
        { position: 0, title: "Small", amount: 1, invoiceTrigger: "on_completion" },
        {
          position: 1,
          title: "Huge",
          amount: MAX_MINOR_AMOUNT - 1,
          invoiceTrigger: "on_completion",
        },
      ],
    });
    await complete(delivery.id);

    expect(await relay.runOnce()).toMatchObject({ deadLettered: 1, retried: 0 });

    expect(await app.get(OutboxDeadLetters).list()).toEqual([
      expect.objectContaining({ topic: "milestone.completed", key: delivery.id }),
    ]);
    expect(await allInvoices()).toEqual([]);
  });

  // §9 row 41
  it("retries after a passing failure", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    vi.spyOn(service, "draftForMilestone").mockRejectedValueOnce(new Error("Connection reset"));
    const { delivery } = await insertActive();
    await complete(delivery.id);

    expect(await relay.runOnce()).toMatchObject({ published: 0, retried: 1, deadLettered: 0 });
    expect(await allInvoices()).toEqual([]);

    await vi.waitFor(async () => expect(await relay.runOnce()).toMatchObject({ published: 1 }), {
      timeout: 10_000,
      interval: 250,
    });
    expect(await allInvoices()).toHaveLength(1);
  });

  // §9 row 29: this app has no queue, so completing can only depend on Postgres.
  it("completes without a queue, and the event waits in the outbox", async () => {
    const { delivery } = await insertActive();

    expect(await complete(delivery.id)).toMatchObject({ status: "completed" });

    const { rows } = await db.execute<{ topic: string }>(
      sql`select topic, key from nest_outbox.messages`,
    );
    expect(rows).toEqual([{ topic: "milestone.completed", key: delivery.id }]);
  });
});
