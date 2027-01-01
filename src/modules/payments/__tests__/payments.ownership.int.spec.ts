import { randomUUID } from "node:crypto";
import { type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { DbExecutor } from "@/core/database/database.types.js";
import { contracts } from "@/modules/contracts/contracts.tables.js";
import { files } from "@/modules/files/files.tables.js";
import { invoiceLineItems, invoices } from "@/modules/invoices/invoices.tables.js";
import { milestones, projects } from "@/modules/projects/projects.tables.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";
import type { FakeClock } from "../../../../test/fakes/clock.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertSignedContract } from "../../../../test/factories/contracts.js";
import { insertReadyFile } from "../../../../test/factories/files.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { insertPayment, insertPaymentAccount } from "../../../../test/factories/payments.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { expectOwnerIsolation, type OwnedRoute } from "../../../../test/helpers/ownership.js";
import { createPaymentsTestApp } from "../../../../test/helpers/payments-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { paymentAccounts, payments } from "../payments.tables.js";

// TRD §9 row 39
describe("Payment ownership isolation", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let clock: FakeClock;
  let ownerA: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app, clock } = await createPaymentsTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    clock.set(new Date("2026-12-31T09:00:00.000Z"));
    ownerA = await insertVerifiedUser(db, { timezone: "UTC" });
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  const http = () => request(app.getHttpServer());
  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const paymentsOf = (id: string) => db.select().from(payments).where(eq(payments.invoiceId, id));
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));
  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };
  const insertOpen = async (overrides: Parameters<typeof insertOpenInvoice>[3] = {}) =>
    (await insertOpenInvoice(db, ownerA.id, clientA.id, overrides)).invoice;
  const removePayment = (id: string, paymentId: string) =>
    http().delete(`/invoices/${id}/payments/${paymentId}`).set(authHeader(tokenA));
  const paymentRoutes = (paymentId: string): readonly OwnedRoute[] => [
    { method: "get", path: (id) => `/invoices/${id}/payments` },
    {
      method: "post",
      path: (id) => `/invoices/${id}/payments`,
      headers: { "Idempotency-Key": randomUUID() },
      body: { amount: 1, method: "cash", paidAt: "2026-12-30T12:00:00.000Z" },
    },
    { method: "delete", path: (id) => `/invoices/${id}/payments/${paymentId}` },
  ];

  it("answers 404 NOT_FOUND to B on every route, and changes nothing", async () => {
    const ownerB = await insertVerifiedUser(db);
    const invoice = await insertOpen({ amountPaid: 50000, amountDue: 154250 });
    const payment = await insertPayment(db, invoice);

    await expectOwnerIsolation(
      app,
      await issueAccessToken(app, ownerB.id),
      invoice.id,
      paymentRoutes(payment.id),
    );

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await paymentsOf(invoice.id)).toEqual([payment]);
    expect(await activityOf(invoice.id)).toEqual([]);
  });

  it("answers 404 for a payment of another invoice of the same owner", async () => {
    const paid = { amountPaid: 50000, amountDue: 154250 };
    const invoice = await insertOpen(paid);
    const other = await insertOpen(paid);
    const payment = await insertPayment(db, invoice);
    await insertPayment(db, other);

    expectProblem(await removePayment(other.id, payment.id), "NOT_FOUND", 404);

    expect(await reload(invoice.id)).toEqual(invoice);
    expect(await reload(other.id)).toEqual(other);
    expect(await paymentsOf(invoice.id)).toEqual([payment]);
  });

  it("never shows B the payment account of A, or changes it", async () => {
    const accountA = await insertPaymentAccount(db, ownerA.id);
    const ownerB = await insertVerifiedUser(db);
    const tokenB = await issueAccessToken(app, ownerB.id);
    const send = (method: "get" | "post", path: string, body?: object) =>
      http()[method](`/payments/account${path}`).set(authHeader(tokenB)).send(body);

    expect((await send("get", "")).body).toMatchObject({ status: "not_connected", country: null });
    expectProblem(await send("post", "/refresh"), "NOT_FOUND", 404);
    expectProblem(await send("post", "/dashboard-link"), "NOT_FOUND", 404);
    const started = await send("post", "/onboarding", { country: "GH", entityType: "company" });
    expect(started.status).toBe(200);

    const rows = await db.select().from(paymentAccounts);
    expect(rows).toHaveLength(2);
    expect(rows.find(({ ownerId }) => ownerId === ownerA.id)).toEqual(accountA);
    expect(rows.find(({ ownerId }) => ownerId === ownerB.id)?.providerAccountId).not.toBe(
      accountA.providerAccountId,
    );
  });

  // §9 row 40: 08-security.md "Account deletion" documents this order.
  describe("owner deleted", () => {
    const DELETION_STEPS: readonly {
      name: string;
      blockedBy: string;
      run: (tx: DbExecutor, ownerId: string) => Promise<unknown>;
    }[] = [
      {
        name: "delete payments",
        blockedBy: "payments",
        run: (tx, ownerId) => tx.delete(payments).where(eq(payments.ownerId, ownerId)),
      },
      {
        name: "unlink milestones",
        blockedBy: "milestones",
        run: (tx, ownerId) =>
          tx.update(milestones).set({ invoiceId: null }).where(eq(milestones.ownerId, ownerId)),
      },
      {
        name: "delete invoices",
        blockedBy: "invoices",
        run: (tx, ownerId) => tx.delete(invoices).where(eq(invoices.ownerId, ownerId)),
      },
      {
        name: "delete projects",
        blockedBy: "projects",
        run: (tx, ownerId) => tx.delete(projects).where(eq(projects.ownerId, ownerId)),
      },
      {
        name: "delete contracts",
        blockedBy: "contracts",
        run: (tx, ownerId) => tx.delete(contracts).where(eq(contracts.ownerId, ownerId)),
      },
      {
        name: "delete files",
        blockedBy: "files",
        run: (tx, ownerId) => tx.delete(files).where(eq(files.ownerId, ownerId)),
      },
    ];
    const deleteUser = (tx: DbExecutor, ownerId: string) =>
      tx.delete(users).where(eq(users.id, ownerId));

    const insertPaidWork = async (owner: UserRow, client: ClientRow) => {
      const { contract } = await insertSignedContract(db, owner.id, client.id);
      const contractPdf = await insertReadyFile(db, owner.id, "contract_pdf");
      await db
        .update(contracts)
        .set({ signedPdfFileId: contractPdf.id })
        .where(eq(contracts.id, contract.id));
      const { project, milestones: rows } = await insertProject(db, owner.id, client.id, {
        contractId: contract.id,
      });
      const invoicePdf = await insertReadyFile(db, owner.id, "invoice_pdf");
      const { invoice } = await insertOpenInvoice(db, owner.id, client.id, {
        projectId: project.id,
        pdfFileId: invoicePdf.id,
        amountPaid: 50000,
        amountDue: 154250,
      });
      await db
        .update(milestones)
        .set({ invoiceId: invoice.id })
        .where(eq(milestones.id, rows[0]!.id));
      await insertPayment(db, invoice);
      return invoice;
    };

    it("deletes everything in the documented order, and nothing of B's", async () => {
      const ownerB = await insertVerifiedUser(db);
      const clientB = await insertClient(db, ownerB.id);
      await insertPaidWork(ownerA, clientA);
      const bInvoice = await insertPaidWork(ownerB, clientB);

      for (const { run } of DELETION_STEPS) await run(db, ownerA.id);
      await deleteUser(db, ownerA.id);

      const owned = [payments, invoiceLineItems, invoices, milestones, projects, contracts, files];
      for (const table of owned) {
        expect(await db.$count(table, eq(table.ownerId, ownerA.id))).toBe(0);
        expect(await db.$count(table, eq(table.ownerId, ownerB.id))).toBeGreaterThan(0);
      }
      expect(await db.$count(users, eq(users.id, ownerA.id))).toBe(0);
      expect(await reload(bInvoice.id)).toEqual(bInvoice);
    });

    it.each(DELETION_STEPS)(
      "fails without the step $name, blocked by $blockedBy",
      async (skipped) => {
        const invoice = await insertPaidWork(ownerA, clientA);

        await expect(
          db.transaction(async (tx) => {
            for (const step of DELETION_STEPS) {
              if (step !== skipped) await step.run(tx, ownerA.id);
            }
            await deleteUser(tx, ownerA.id);
          }),
        ).rejects.toMatchObject({ cause: { code: "23503", table: skipped.blockedBy } });

        expect(await reload(invoice.id)).toEqual(invoice);
      },
    );
  });
});
