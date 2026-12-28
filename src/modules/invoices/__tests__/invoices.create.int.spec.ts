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
import { insertInvoice, insertOpenInvoice } from "../../../../test/factories/invoices.js";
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
import { InvoicesService } from "../invoices.service.js";
import { invoiceLineItems, invoices } from "../invoices.tables.js";

const LINE = { description: "x", quantity: 1, unitAmount: 1 };
const EXAMPLE_LINES = [
  { description: "Design", quantity: 1, unitAmount: 50000 },
  { description: "Stock photos", quantity: 2.5, unitAmount: 1200 },
];

// TRD §9 rows 1, 2, 17, 20
describe("Create and get invoices", () => {
  let db: TestDatabase;
  let redis: Redis;
  let app: INestApplication<App>;
  let ownerA: UserRow;
  let ownerB: UserRow;
  let clientA: ClientRow;
  let tokenA: string;
  let tokenB: string;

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
    tokenB = await issueAccessToken(app, ownerB.id);
  });

  const http = () => request(app.getHttpServer());
  const minimal = () => ({ source: "custom", clientId: clientA.id, currency: "USD" });
  const example = () => ({
    ...minimal(),
    lineItems: EXAMPLE_LINES,
    discount: 3000,
    taxRateBps: 750,
    dueOn: "2027-01-14",
    notes: "  Thank you!  ",
  });
  const createInvoice = (
    body: object,
    { as = tokenA, key = randomUUID() }: { as?: string; key?: string } = {},
  ) => http().post("/invoices").set(authHeader(as)).set("Idempotency-Key", key).send(body);
  const getInvoice = (id: string, as = tokenA) => http().get(`/invoices/${id}`).set(authHeader(as));
  const countInvoices = () => db.$count(invoices);

  const expectProblem = (res: request.Response, errorCode: string, statusCode: number) => {
    expect(res.status).toBe(statusCode);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body).toMatchObject({ success: false, errorCode, statusCode });
  };

  describe("POST /invoices", () => {
    it("creates an empty draft with defaults and its problems", async () => {
      const res = await createInvoice(minimal());

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        id: expect.any(String),
        number: "INV-0001",
        status: "draft",
        overdue: false,
        clientId: clientA.id,
        projectId: null,
        milestoneId: null,
        currency: "USD",
        lineItems: [],
        subtotal: 0,
        discount: 0,
        taxRateBps: 0,
        tax: 0,
        total: 0,
        amountPaid: 0,
        amountDue: 0,
        dueOn: null,
        notes: null,
        problems: ["no_line_items", "zero_total"],
        publicUrl: null,
        pdfFileId: null,
        sentAt: null,
        viewedAt: null,
        paidAt: null,
        voidedAt: null,
        voidReason: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
    });

    it("computes the totals from lines, discount and tax, and GET returns the same", async () => {
      const res = await createInvoice(example());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        number: "INV-0001",
        subtotal: 53000,
        discount: 3000,
        taxRateBps: 750,
        tax: 3750,
        total: 53750,
        amountPaid: 0,
        amountDue: 53750,
        dueOn: "2027-01-14",
        notes: "Thank you!",
        problems: [],
      });
      expect(res.body.lineItems).toEqual([
        { id: expect.any(String), kind: "custom", ...EXAMPLE_LINES[0], amount: 50000 },
        { id: expect.any(String), kind: "custom", ...EXAMPLE_LINES[1], amount: 3000 },
      ]);

      const fetched = await getInvoice(res.body.id);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(res.body);
    });

    it("accepts 99 lines", async () => {
      const res = await createInvoice({
        ...minimal(),
        lineItems: Array.from({ length: 99 }, () => LINE),
      });

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ subtotal: 99, amountDue: 99 });
      expect(await db.$count(invoiceLineItems, eq(invoiceLineItems.invoiceId, res.body.id))).toBe(
        99,
      );
    });

    it("stores blank notes as null", async () => {
      expect((await createInvoice({ ...minimal(), notes: "  " })).body.notes).toBeNull();
    });

    it("records invoice.created by the owner", async () => {
      const res = await createInvoice(minimal());

      const activity = await db
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.subjectId, res.body.id));
      expect(activity).toEqual([
        expect.objectContaining({
          ownerId: ownerA.id,
          subjectType: "invoice",
          action: "invoice.created",
          actor: "owner",
        }),
      ]);
    });

    // §9 row 17
    it("answers 400 IDEMPOTENCY_KEY_REQUIRED without a key", async () => {
      const res = await http().post("/invoices").set(authHeader(tokenA)).send(minimal());

      expectProblem(res, "IDEMPOTENCY_KEY_REQUIRED", 400);
      expect(await countInvoices()).toBe(0);
    });

    // §9 row 17
    it("replays the first 201 for the same key, creating one invoice and using one number", async () => {
      const first = await createInvoice(example(), { key: "invoice-1" });
      const second = await createInvoice(example(), { key: "invoice-1" });

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body).toEqual(first.body);
      expect(await countInvoices()).toBe(1);
      expect((await createInvoice(minimal())).body.number).toBe("INV-0002");
    });

    it("gives two concurrent creates distinct numbers", async () => {
      const created = await Promise.all([createInvoice(minimal()), createInvoice(minimal())]);

      expect(created.map((res) => res.status)).toEqual([201, 201]);
      expect(new Set(created.map((res) => res.body.number))).toEqual(
        new Set(["INV-0001", "INV-0002"]),
      );
    });

    it("numbers each owner's invoices independently", async () => {
      const clientB = await insertClient(db, ownerB.id);
      await createInvoice(minimal());

      const res = await createInvoice({ ...minimal(), clientId: clientB.id }, { as: tokenB });

      expect(res.body.number).toBe("INV-0001");
    });

    // §9 row 20
    it("refuses an archived client: 409 CLIENT_ARCHIVED", async () => {
      const archived = await insertArchivedClient(db, ownerA.id);

      expectProblem(
        await createInvoice({ ...minimal(), clientId: archived.id }),
        "CLIENT_ARCHIVED",
        409,
      );
      expect(await countInvoices()).toBe(0);
    });

    it.each([
      ["another owner's client", true],
      ["an unknown client", false],
    ])("answers 404 NOT_FOUND for %s", async (_label, otherOwners) => {
      const clientId = otherOwners ? (await insertClient(db, ownerB.id)).id : randomUUID();

      expectProblem(await createInvoice({ ...minimal(), clientId }), "NOT_FOUND", 404);
      expect(await countInvoices()).toBe(0);
    });

    it("answers 401 without a token", async () => {
      expectProblem(await http().post("/invoices").send({}), "UNAUTHORIZED", 401);
    });

    // §9 row 1
    it.each([
      ["a missing source", { source: undefined }],
      ["an unknown source", { source: "proposal" }],
      [
        "custom fields with the milestone source",
        { source: "milestone", milestoneId: randomUUID() },
      ],
      ["an unknown field", { title: "x" }],
      ["a status", { status: "open" }],
      ["an unknown currency", { currency: "XYZ" }],
      ["a negative discount", { discount: -1 }],
      ["a tax rate over 100%", { taxRateBps: 10001 }],
      ["a bad date", { dueOn: "14/01/2027" }],
      ["notes over 5000 characters", { notes: "x".repeat(5001) }],
      ["a zero quantity", { lineItems: [{ ...LINE, quantity: 0 }] }],
      ["a quantity with 4 decimals", { lineItems: [{ ...LINE, quantity: 1.2345 }] }],
      ["a negative unit amount", { lineItems: [{ ...LINE, unitAmount: -1 }] }],
      ["a blank description", { lineItems: [{ ...LINE, description: " " }] }],
      ["a client-sent line kind", { lineItems: [{ ...LINE, kind: "milestone" }] }],
      ["100 lines", { lineItems: Array.from({ length: 100 }, () => LINE) }],
    ])("refuses %s: 422 VALIDATION_FAILED with errors[]", async (_label, overrides) => {
      const res = await createInvoice({ ...minimal(), ...overrides });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual(expect.arrayContaining([expect.anything()]));
      expect(await countInvoices()).toBe(0);
    });

    // §9 row 2
    it.each([
      ["a discount over the subtotal", { lineItems: EXAMPLE_LINES, discount: 53001 }, "discount"],
      ["a discount without lines", { discount: 1 }, "discount"],
      [
        "a line amount over MAX_MINOR_AMOUNT",
        { lineItems: [LINE, { ...LINE, quantity: 2, unitAmount: MAX_MINOR_AMOUNT }] },
        "lineItems.1",
      ],
      [
        "a subtotal over MAX_MINOR_AMOUNT",
        { lineItems: [{ ...LINE, unitAmount: MAX_MINOR_AMOUNT }, LINE] },
        "lineItems",
      ],
      [
        "a tax that takes the total over MAX_MINOR_AMOUNT",
        { lineItems: [{ ...LINE, unitAmount: MAX_MINOR_AMOUNT }], taxRateBps: 1 },
        "taxRateBps",
      ],
    ])("refuses %s: 422 at the field", async (_label, overrides, path) => {
      const res = await createInvoice({ ...minimal(), ...overrides });

      expectProblem(res, "VALIDATION_FAILED", 422);
      expect(res.body.errors).toEqual([expect.objectContaining({ path })]);
      expect(await countInvoices()).toBe(0);
    });

    it("uses no number when the insert fails", async () => {
      await expect(
        app.get(InvoicesService).create(ownerA.id, {
          source: "custom",
          clientId: clientA.id,
          currency: "USD",
          lineItems: [],
          discount: 0,
          taxRateBps: 0,
          dueOn: null,
          notes: "x".repeat(5001),
        }),
      ).rejects.toThrow();

      expect((await createInvoice(minimal())).body.number).toBe("INV-0001");
    });
  });

  describe("GET /invoices/:id", () => {
    it("answers 404 NOT_FOUND for an unknown id", async () => {
      const res = await getInvoice(randomUUID());

      expectProblem(res, "NOT_FOUND", 404);
      expect(res.body.detail).toBe("Invoice not found.");
    });

    it("answers 422 VALIDATION_FAILED for a malformed id", async () => {
      expectProblem(await getInvoice("not-a-uuid"), "VALIDATION_FAILED", 422);
    });

    it("reports a past due date as a problem on a draft, and as overdue once open", async () => {
      const draft = await insertInvoice(db, ownerA.id, clientA.id, { dueOn: "2020-01-01" });
      const open = await insertOpenInvoice(db, ownerA.id, clientA.id, { dueOn: "2020-01-01" });

      expect((await getInvoice(draft.invoice.id)).body).toMatchObject({
        overdue: false,
        problems: ["due_on_past"],
      });
      expect((await getInvoice(open.invoice.id)).body).toMatchObject({
        overdue: true,
        problems: [],
      });
    });
  });
});
