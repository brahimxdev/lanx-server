import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbExecutor } from "@/core/database/database.types.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertInvoice } from "../../../../test/factories/invoices.js";
import { insertArchivedProject, insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createProjectsTestApp } from "../../../../test/helpers/projects-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { ProjectsRepository } from "../projects.repository.js";
import { ProjectsService } from "../projects.service.js";
import { milestones, type NewMilestoneRow, projects } from "../projects.tables.js";

const NOW = new Date("2027-01-04T10:00:00.000Z");
const COMPLETED_AT = new Date("2027-01-02T09:00:00.000Z");
const HANDLED_AT = new Date("2027-01-03T09:00:00.000Z");

type Item = Omit<NewMilestoneRow, "ownerId" | "projectId">;

const completedItem = (overrides: Partial<Item> = {}): Item => ({
  position: 0,
  title: "Delivery",
  amount: 100,
  invoiceTrigger: "on_completion",
  status: "completed",
  completedAt: COMPLETED_AT,
  ...overrides,
});

const dueItem = (overrides: Partial<Item> = {}): Item => ({
  position: 0,
  title: "Deposit",
  amount: 100,
  invoiceTrigger: "on_due_date",
  dueOn: "2027-01-04",
  ...overrides,
});

// 07 TRD §9 row 13
describe("Milestone billing", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let service: ProjectsService;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createProjectsTestApp(db));
    service = app.get(ProjectsService, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(NOW);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const reload = async (id: string) => {
    const [row] = await db.select().from(milestones).where(eq(milestones.id, id));
    return row;
  };

  const insertBillable = async () => {
    const { project, milestones: rows } = await insertProject(db, ownerA.id, clientA.id);
    const { invoice } = await insertInvoice(db, ownerA.id, clientA.id, { projectId: project.id });
    return { project, first: rows[0]!, second: rows[1]!, invoice };
  };

  const anotherInvoice = async (projectId: string) =>
    (await insertInvoice(db, ownerA.id, clientA.id, { projectId })).invoice;

  const insertItem = async (item: Item) =>
    (await insertProject(db, ownerA.id, clientA.id, { milestones: [item] })).milestones[0]!;

  describe("locks", () => {
    it("lockMilestoneForBilling returns the milestone with its project, whatever its status", async () => {
      const { project, milestones: rows } = await insertArchivedProject(db, ownerA.id, clientA.id);

      const locked = await db.transaction((tx) =>
        service.lockMilestoneForBilling(tx, ownerA.id, rows[0]!.id),
      );

      expect(locked).toEqual({ project, milestone: rows[0] });
    });

    it("lockForBilling returns the project", async () => {
      const { project } = await insertBillable();

      expect(
        await db.transaction((tx) => service.lockForBilling(tx, ownerA.id, project.id)),
      ).toEqual(project);
    });

    it("both hold the project's row lock", async () => {
      const { project, first } = await insertBillable();

      for (const lock of [
        (tx: DbExecutor) => service.lockForBilling(tx, ownerA.id, project.id),
        (tx: DbExecutor) => service.lockMilestoneForBilling(tx, ownerA.id, first.id),
      ]) {
        await db.transaction(async (tx) => {
          await lock(tx);
          await expect(
            db
              .select()
              .from(projects)
              .where(eq(projects.id, project.id))
              .for("update", { noWait: true }),
          ).rejects.toMatchObject({ cause: { code: "55P03" } });
        });
      }
    });

    it("answer 404 for unknown ids and another owner's", async () => {
      const { project, first } = await insertBillable();

      for (const [ownerId, projectId, milestoneId] of [
        [ownerA.id, randomUUID(), randomUUID()],
        [ownerB.id, project.id, first.id],
      ] as const) {
        await expect(service.lockForBilling(db, ownerId, projectId)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
        await expect(
          service.lockMilestoneForBilling(db, ownerId, milestoneId),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
      }
    });
  });

  describe("linkInvoice", () => {
    it("sets the invoice and the time it was handled", async () => {
      const { first, second, invoice } = await insertBillable();

      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);

      expect(await reload(first.id)).toMatchObject({
        invoiceId: invoice.id,
        autoInvoiceHandledAt: NOW,
      });
      expect(await reload(second.id)).toEqual(second);
    });

    it("refuses a second invoice: 409 PROJECT_MILESTONE_INVOICED", async () => {
      const { project, first, invoice } = await insertBillable();
      const other = await anotherInvoice(project.id);
      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);

      await expect(service.linkInvoice(db, ownerA.id, first.id, other.id)).rejects.toMatchObject({
        code: "PROJECT_MILESTONE_INVOICED",
        status: 409,
      });

      expect(await reload(first.id)).toMatchObject({ invoiceId: invoice.id });
    });

    it("lets one of two concurrent transactions link", async () => {
      const { project, first, invoice } = await insertBillable();
      const other = await anotherInvoice(project.id);

      const results = await Promise.allSettled(
        [invoice, other].map(({ id }) =>
          db.transaction((tx) => service.linkInvoice(tx, ownerA.id, first.id, id)),
        ),
      );

      const refused = results.filter((result) => result.status === "rejected");
      expect(refused).toEqual([
        expect.objectContaining({
          reason: expect.objectContaining({ code: "PROJECT_MILESTONE_INVOICED" }),
        }),
      ]);
      const winner = results[0]!.status === "fulfilled" ? invoice : other;
      expect(await reload(first.id)).toMatchObject({ invoiceId: winner.id });
    });

    it("links an invoice to one milestone only", async () => {
      const { first, second, invoice } = await insertBillable();
      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);

      await expect(service.linkInvoice(db, ownerA.id, second.id, invoice.id)).rejects.toMatchObject(
        { cause: { constraint: "milestones_invoice_id_key" } },
      );
    });

    it("answers 404 for an unknown milestone and another owner's, linked or not", async () => {
      const { first, second, invoice } = await insertBillable();
      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);

      for (const [ownerId, id] of [
        [ownerA.id, randomUUID()],
        [ownerB.id, first.id],
        [ownerB.id, second.id],
      ] as const) {
        await expect(service.linkInvoice(db, ownerId, id, invoice.id)).rejects.toMatchObject({
          code: "NOT_FOUND",
        });
      }

      expect(await reload(second.id)).toEqual(second);
    });
  });

  describe("unlinkInvoice", () => {
    it("clears the invoice, keeps the marker and lets the milestone be billed again", async () => {
      const { project, first, invoice } = await insertBillable();
      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);

      await service.unlinkInvoice(db, ownerA.id, invoice.id);

      expect(await reload(first.id)).toMatchObject({ invoiceId: null, autoInvoiceHandledAt: NOW });
      const other = await anotherInvoice(project.id);
      await service.linkInvoice(db, ownerA.id, first.id, other.id);
      expect(await reload(first.id)).toMatchObject({ invoiceId: other.id });
    });

    it("does nothing for an unlinked invoice or another owner's", async () => {
      const { project, first, invoice } = await insertBillable();
      const other = await anotherInvoice(project.id);
      await service.linkInvoice(db, ownerA.id, first.id, invoice.id);
      const before = await reload(first.id);

      await service.unlinkInvoice(db, ownerA.id, other.id);
      await service.unlinkInvoice(db, ownerB.id, invoice.id);

      expect(await reload(first.id)).toEqual(before);
    });
  });

  it("getMilestoneIdsByInvoice maps the owner's linked invoices only", async () => {
    const { project, first, second, invoice } = await insertBillable();
    const other = await anotherInvoice(project.id);
    const unlinked = await anotherInvoice(project.id);
    await service.linkInvoice(db, ownerA.id, first.id, invoice.id);
    await service.linkInvoice(db, ownerA.id, second.id, other.id);
    const ids = [invoice.id, other.id, unlinked.id];

    expect(await service.getMilestoneIdsByInvoice(ownerA.id, ids)).toEqual(
      new Map([
        [invoice.id, first.id],
        [other.id, second.id],
      ]),
    );
    expect(await service.getMilestoneIdsByInvoice(ownerB.id, ids)).toEqual(new Map());
    expect(await service.getMilestoneIdsByInvoice(ownerA.id, [])).toEqual(new Map());
  });

  describe.each([
    {
      name: "listCompletedUnbilledForSystem",
      item: completedItem,
      list: (page: { afterId?: string; limit: number }) =>
        service.listCompletedUnbilledForSystem({ ...page, completedBefore: NOW }),
      notReady: [
        completedItem({ completedAt: NOW }),
        completedItem({ status: "pending", completedAt: null }),
        completedItem({ invoiceTrigger: "on_due_date", dueOn: "2027-01-01" }),
      ],
    },
    {
      name: "listDueUnbilledForSystem",
      item: dueItem,
      list: (page: { afterId?: string; limit: number }) =>
        service.listDueUnbilledForSystem({ ...page, dueOnOrBefore: "2027-01-04" }),
      notReady: [dueItem({ dueOn: "2027-01-05" }), dueItem({ invoiceTrigger: "on_completion" })],
    },
  ])("$name", ({ item, list, notReady }) => {
    it("leaves out archived projects, linked, handled and unready milestones", async () => {
      const ready = await insertItem(item());
      await insertArchivedProject(db, ownerA.id, clientA.id, { milestones: [item()] });
      await insertItem(item({ autoInvoiceHandledAt: HANDLED_AT }));
      const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);
      await insertItem(item({ invoiceId: invoice.id }));
      for (const unready of notReady) await insertItem(unready);

      expect(await list({ limit: 10 })).toEqual([
        { id: ready.id, ownerId: ownerA.id, dueOn: ready.dueOn },
      ]);
    });

    it("pages by id across owners", async () => {
      const clientB = await insertClient(db, ownerB.id);
      const { milestones: rowsB } = await insertProject(db, ownerB.id, clientB.id, {
        milestones: [item()],
      });
      const rows = [rowsB[0]!, await insertItem(item()), await insertItem(item())]
        .map(({ id, ownerId, dueOn }) => ({ id, ownerId, dueOn }))
        .sort((a, b) => (a.id < b.id ? -1 : 1));

      expect(await list({ limit: 2 })).toEqual(rows.slice(0, 2));
      expect(await list({ limit: 2, afterId: rows[1]!.id })).toEqual(rows.slice(2));
    });
  });

  // §9 row 13
  describe("a schedule edit racing a link", () => {
    const bill = (milestoneId: string, invoiceId: string) =>
      db.transaction(async (tx) => {
        const { milestone } = await service.lockMilestoneForBilling(tx, ownerA.id, milestoneId);
        await service.linkInvoice(tx, ownerA.id, milestoneId, invoiceId);
        return milestone;
      });

    const spyOnLock = () =>
      vi.spyOn(app.get(ProjectsRepository, { strict: false }), "lockForOwner");

    const billDuring = async (
      projectId: string,
      milestoneId: string,
      invoiceId: string,
      edit: (tx: DbExecutor) => Promise<unknown>,
    ) => {
      const lock = spyOnLock();
      const { result } = await db.transaction(async (tx) => {
        await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
        const settled = Promise.allSettled([bill(milestoneId, invoiceId)]);
        await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
        await edit(tx);
        return { result: settled };
      });
      return (await result)[0];
    };

    it("bills the new amount when the edit comes first", async () => {
      const { project, first, invoice } = await insertBillable();

      const result = await billDuring(project.id, first.id, invoice.id, (tx) =>
        tx.update(milestones).set({ amount: 12345 }).where(eq(milestones.id, first.id)),
      );

      expect(result).toMatchObject({ status: "fulfilled", value: { amount: 12345 } });
      expect(await reload(first.id)).toMatchObject({ amount: 12345, invoiceId: invoice.id });
    });

    it("answers 404 when the edit removed the milestone first", async () => {
      const { project, first, invoice } = await insertBillable();

      const result = await billDuring(project.id, first.id, invoice.id, (tx) =>
        tx.delete(milestones).where(eq(milestones.id, first.id)),
      );

      expect(result).toMatchObject({ status: "rejected", reason: { code: "NOT_FOUND" } });
    });

    it("refuses the edit when the link comes first: 409 PROJECT_MILESTONE_INVOICED", async () => {
      const { project, first, second, invoice } = await insertBillable();
      const lock = spyOnLock();

      const { response } = await db.transaction(async (tx) => {
        await service.lockMilestoneForBilling(tx, ownerA.id, first.id);
        const patched = request(app.getHttpServer())
          .patch(`/projects/${project.id}`)
          .set(authHeader(tokenA))
          .send({
            schedule: {
              billingType: "milestone",
              totalAmount: 1000 + second.amount,
              milestones: [first, second].map(
                ({ id, title, description, amount, dueOn, invoiceTrigger }) => ({
                  id,
                  title,
                  description,
                  amount: id === first.id ? 1000 : amount,
                  dueOn,
                  invoiceTrigger,
                }),
              ),
            },
          })
          .then((res) => res);
        await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(2));
        await service.linkInvoice(tx, ownerA.id, first.id, invoice.id);
        return { response: patched };
      });

      const res = await response;
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ errorCode: "PROJECT_MILESTONE_INVOICED" });
      expect(await reload(first.id)).toMatchObject({
        amount: first.amount,
        invoiceId: invoice.id,
      });
    });
  });
});
