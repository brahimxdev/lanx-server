import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import request from "supertest";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityEvents } from "@/core/activity/index.js";
import { MAX_MINOR_AMOUNT } from "@/core/money/index.js";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertArchivedClient, insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertProject } from "../../../../test/factories/projects.js";
import { insertUser } from "../../../../test/factories/users.js";
import { authHeader, issueAccessToken } from "../../../../test/helpers/auth.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { connectTestRedis, flushTestRedis } from "../../../../test/setup/redis.js";
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const SENT_INVOICES = [
  ["open", insertOpenInvoice],
  ["paid", insertPaidInvoice],
  ["void", insertVoidInvoice],
] as const;

// TRD §9 rows 1, 2, 20, 22, 28
describe("Update invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;

  beforeAll(async () => {
    db = connectTestDatabase();
    redis = connectTestRedis();
    ({ app } = await createInvoicesTestApp(db));
  });

  afterAll(async () => {
    await app.close();
    await redis.quit();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    await flushTestRedis(redis);
    ownerA = await insertUser(db);
    ownerB = await insertUser(db);
    clientA = await insertClient(db, ownerA.id);
    tokenA = await issueAccessToken(app, ownerA.id);
  });

  const http = () => request(app.getHttpServer());
  const patchInvoice = (id: string, body: object) =>
    http().patch(`/invoices/${id}`).set(authHeader(tokenA)).send(body);
  const insertDraft = () => insertInvoice(db, ownerA.id, clientA.id, { dueOn: "2027-01-14" });

  const reload = async (id: string) => {
    const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
    const lines = await db
      .select()
      .from(invoiceLineItems)
      .where(eq(invoiceLineItems.invoiceId, id))
      .orderBy(invoiceLineItems.position);
    return { invoice, lines };
  };
  const activityOf = (id: string) =>
    db.select().from(activityEvents).where(eq(activityEvents.subjectId, id));

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  it("changes only the fields that were sent and records invoice.updated", async () => {
    const { invoice, lines } = await insertDraft();

    const res = await patchInvoice(invoice.id, { currency: "EUR", notes: "" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      number: invoice.number,
      clientId: clientA.id,
      currency: "EUR",
      notes: null,
      dueOn: "2027-01-14",
      subtotal: 200000,
      discount: 10000,
      taxRateBps: 750,
      tax: 14250,
      total: 204250,
      amountDue: 204250,
      problems: [],
    });
    expect((await reload(invoice.id)).lines).toEqual(lines);
    expect(await activityOf(invoice.id)).toEqual([
      expect.objectContaining({ action: "invoice.updated", actor: "owner", ownerId: ownerA.id }),
    ]);
  });

  it("clears dueOn with null", async () => {
    const { invoice } = await insertDraft();

    expect((await patchInvoice(invoice.id, { dueOn: null })).body.dueOn).toBeNull();
  });

  it("replaces the lines in array order and recomputes the totals and amount due", async () => {
    const { invoice } = await insertDraft();

    const res = await patchInvoice(invoice.id, {
      lineItems: [
        { description: "Website", quantity: 2.5, unitAmount: 100000 },
        { description: "Hosting", quantity: 1, unitAmount: 10000 },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      lineItems: [
        { kind: "custom", description: "Website", quantity: 2.5, amount: 250000 },
        { kind: "custom", description: "Hosting", quantity: 1, amount: 10000 },
      ],
      subtotal: 260000,
      discount: 10000,
      tax: 18750,
      total: 268750,
      amountDue: 268750,
    });
    const stored = await reload(invoice.id);
    expect(stored.invoice).toMatchObject({ total: 268750, amountDue: 268750 });
    expect(stored.lines.map((line) => [line.position, line.quantity])).toEqual([
      [0, "2.500"],
      [1, "1.000"],
    ]);
  });

  it("removes every line with [] once the discount is cleared too", async () => {
    const { invoice } = await insertDraft();

    const res = await patchInvoice(invoice.id, { lineItems: [], discount: 0 });

    expect(res.body).toMatchObject({
      lineItems: [],
      total: 0,
      amountDue: 0,
      problems: ["no_line_items", "zero_total"],
    });
    expect((await reload(invoice.id)).lines).toHaveLength(0);
  });

  it("recomputes from the stored lines when only the discount or tax rate changes", async () => {
    const { invoice } = await insertDraft();

    const res = await patchInvoice(invoice.id, { discount: 0, taxRateBps: 1000 });

    expect(res.body).toMatchObject({
      subtotal: 200000,
      tax: 20000,
      total: 220000,
      amountDue: 220000,
    });
  });

  it("applies both of two racing edits, with totals that match", async () => {
    const { invoice } = await insertDraft();

    const results = await Promise.all([
      patchInvoice(invoice.id, {
        lineItems: [{ description: "Website", quantity: 1, unitAmount: 300000 }],
      }),
      patchInvoice(invoice.id, { taxRateBps: 0 }),
    ]);

    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect((await reload(invoice.id)).invoice).toMatchObject({
      subtotal: 300000,
      discount: 10000,
      taxRateBps: 0,
      tax: 0,
      total: 290000,
      amountDue: 290000,
    });
    expect(await activityOf(invoice.id)).toHaveLength(2);
  });

  describe("changing the client", () => {
    it("moves to another active client", async () => {
      const { invoice } = await insertDraft();
      const other = await insertClient(db, ownerA.id);

      const res = await patchInvoice(invoice.id, { clientId: other.id });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ clientId: other.id, total: 204250 });
    });

    // §9 row 20
    it("refuses an archived client: 409 CLIENT_ARCHIVED, row unchanged", async () => {
      const { invoice } = await insertDraft();
      const archived = await insertArchivedClient(db, ownerA.id);

      expectProblem(
        await patchInvoice(invoice.id, { clientId: archived.id }),
        "CLIENT_ARCHIVED",
        409,
      );
      expect((await reload(invoice.id)).invoice).toEqual(invoice);
    });

    it("doesn't re-check the current client when the same clientId is sent", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);
      const { invoice } = await insertInvoice(db, ownerA.id, archived.id);

      expect((await patchInvoice(invoice.id, { clientId: archived.id })).status).toBe(200);
    });

    it("answers 404 NOT_FOUND for another owner's client, row unchanged", async () => {
      const { invoice } = await insertDraft();
      const foreign = await insertClient(db, ownerB.id);

      expectProblem(await patchInvoice(invoice.id, { clientId: foreign.id }), "NOT_FOUND", 404);
      expect((await reload(invoice.id)).invoice).toEqual(invoice);
    });
  });

  describe("a milestone invoice", () => {
    const LINE = { description: "Stock photos", quantity: 2, unitAmount: 1500 };

    const createDraft = async () => {
      const { milestones } = await insertProject(db, ownerA.id, clientA.id);
      const res = await http()
        .post("/invoices")
        .set(authHeader(tokenA))
        .set("Idempotency-Key", randomUUID())
        .send({ source: "milestone", milestoneId: milestones[0]!.id });
      expect(res.status).toBe(201);
      return { id: res.body.id as string, milestoneId: milestones[0]!.id };
    };

    // §9 row 28
    it.each([
      ["another client", async () => ({ clientId: (await insertClient(db, ownerA.id)).id })],
      ["the same client", async () => ({ clientId: clientA.id })],
      ["another currency", async () => ({ currency: "EUR" })],
      ["the same currency with other fields", async () => ({ currency: "USD", notes: "x" })],
    ])("refuses %s: 409 INVOICE_TERMS_LOCKED, nothing changed", async (_label, body) => {
      const { id } = await createDraft();
      const before = await reload(id);

      expectProblem(await patchInvoice(id, await body()), "INVOICE_TERMS_LOCKED", 409);

      expect(await reload(id)).toEqual(before);
      expect(await activityOf(id)).toHaveLength(1);
    });

    it("puts custom lines after the milestone line, and [] removes only them", async () => {
      const { id, milestoneId } = await createDraft();

      const added = await patchInvoice(id, { lineItems: [LINE] });

      expect(added.status).toBe(200);
      expect(added.body).toMatchObject({
        milestoneId,
        lineItems: [
          { kind: "milestone", description: "Deposit", amount: 90000 },
          { kind: "custom", description: "Stock photos", amount: 3000 },
        ],
        subtotal: 93000,
        tax: 6975,
        total: 99975,
        amountDue: 99975,
      });
      expect((await reload(id)).lines.map((line) => [line.position, line.kind])).toEqual([
        [0, "milestone"],
        [1, "custom"],
      ]);

      const emptied = await patchInvoice(id, { lineItems: [] });

      expect(emptied.status).toBe(200);
      expect(emptied.body.lineItems).toEqual([added.body.lineItems[0]]);
      expect(emptied.body).toMatchObject({ milestoneId, subtotal: 90000, total: 96750 });
      expect((await reload(id)).lines).toHaveLength(1);
    });

    it("changes the discount, tax rate, notes and due date, and keeps every line", async () => {
      const { id } = await createDraft();
      await patchInvoice(id, { lineItems: [LINE] });

      const res = await patchInvoice(id, {
        discount: 93000,
        taxRateBps: 0,
        notes: "Thanks",
        dueOn: "2027-01-14",
      });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        subtotal: 93000,
        discount: 93000,
        total: 0,
        notes: "Thanks",
        dueOn: "2027-01-14",
      });
      expect(res.body.lineItems).toHaveLength(2);
    });

    it("accepts 99 custom lines", async () => {
      const { id } = await createDraft();

      const res = await patchInvoice(id, { lineItems: Array.from({ length: 99 }, () => LINE) });

      expect(res.status).toBe(200);
      expect(res.body.lineItems).toHaveLength(100);
    });

    it("reports a bad custom line at its index in the request", async () => {
      const { id } = await createDraft();

      const res = await patchInvoice(id, {
        lineItems: [LINE, { ...LINE, unitAmount: MAX_MINOR_AMOUNT }],
      });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([expect.objectContaining({ path: "lineItems.1" })]);
    });
  });

  // §9 row 1
  it.each([
    ["an empty body", {}],
    ["an unknown field", { status: "open" }],
    ["a source", { source: "custom" }],
    ["a null currency", { currency: null }],
    [
      "100 lines",
      {
        lineItems: Array.from({ length: 100 }, () => ({
          description: "x",
          quantity: 1,
          unitAmount: 1,
        })),
      },
    ],
  ])("refuses %s: 422 VALIDATION_FAILED", async (_label, body) => {
    const { invoice } = await insertDraft();

    expectProblem(await patchInvoice(invoice.id, body), "VALIDATION_FAILED", 422);
    expect((await reload(invoice.id)).invoice).toEqual(invoice);
  });

  // §9 row 2
  it.each([
    ["a discount over the stored subtotal", { discount: 200001 }],
    [
      "new lines below the stored discount",
      { lineItems: [{ description: "x", quantity: 1, unitAmount: 9999 }] },
    ],
  ])("refuses %s: 422 at discount, nothing changed", async (_label, body) => {
    const { invoice, lines } = await insertDraft();

    const res = await patchInvoice(invoice.id, body);

    expectProblem(res, "VALIDATION_FAILED", 422);
    expect(res.body.errors).toEqual([expect.objectContaining({ path: "discount" })]);
    expect(await reload(invoice.id)).toEqual({ invoice, lines });
    expect(await activityOf(invoice.id)).toHaveLength(0);
  });

  // §9 row 22
  it.each(SENT_INVOICES)(
    "refuses to edit an invoice that is %s: 409 INVOICE_INVALID_STATE, nothing changed",
    async (_status, insert) => {
      const { invoice, lines } = await insert(db, ownerA.id, clientA.id);

      expectProblem(
        await patchInvoice(invoice.id, { notes: "Changed", lineItems: [] }),
        "INVOICE_INVALID_STATE",
        409,
      );
      expect(await reload(invoice.id)).toEqual({ invoice, lines });
      expect(await activityOf(invoice.id)).toHaveLength(0);
    },
  );

  it("answers 404 NOT_FOUND for an unknown id", async () => {
    expectProblem(await patchInvoice(randomUUID(), { notes: "x" }), "NOT_FOUND", 404);
  });
});
