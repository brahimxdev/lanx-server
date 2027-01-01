import { type INestApplication } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { App } from "supertest/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ClientRow } from "@/modules/clients/clients.tables.js";
import type { UserRow } from "@/modules/users/users.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import {
  insertInvoice,
  insertOpenInvoice,
  insertPaidInvoice,
  insertVoidInvoice,
} from "../../../../test/factories/invoices.js";
import { insertVerifiedUser } from "../../../../test/factories/users.js";
import { createInvoicesTestApp } from "../../../../test/helpers/invoices-app.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { InvoicesService, type ReceivedMoney } from "../invoices.service.js";
import { invoices } from "../invoices.tables.js";

const PAID_AT = new Date("2026-12-30T12:00:00.000Z");

// TRD 08 §5, invoice balance
describe("Settle an invoice", () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let service: InvoicesService;
  let ownerA: UserRow;
  let clientA: ClientRow;

  beforeAll(async () => {
    db = connectTestDatabase();
    ({ app } = await createInvoicesTestApp(db));
    service = app.get(InvoicesService, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerA = await insertVerifiedUser(db);
    clientA = await insertClient(db, ownerA.id);
  });

  const reload = async (id: string) => {
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    return row;
  };
  const settle = (id: string, input: ReceivedMoney, ownerId = ownerA.id) =>
    db.transaction((tx) => service.settle(tx, ownerId, id, input));

  it.each([
    ["short", 204249, { status: "open", amountPaid: 204249, amountDue: 1, paidAt: null }],
    ["exact", 204250, { status: "paid", amountPaid: 204250, amountDue: 0, paidAt: PAID_AT }],
    ["over", 250000, { status: "paid", amountPaid: 204250, amountDue: 0, paidAt: PAID_AT }],
  ])("%s: stores and returns the balance", async (_label, received, balance) => {
    const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id);

    const settled = await settle(invoice.id, { received, paidAt: PAID_AT });

    expect(settled).toMatchObject(balance);
    expect(await reload(invoice.id)).toEqual(settled);
  });

  it("reopens a paid invoice that is no longer covered", async () => {
    const { invoice } = await insertPaidInvoice(db, ownerA.id, clientA.id);

    await settle(invoice.id, { received: 50000, paidAt: PAID_AT });

    expect(await reload(invoice.id)).toMatchObject({
      status: "open",
      amountPaid: 50000,
      amountDue: 154250,
      paidAt: null,
    });
  });

  it("changes nothing on a void invoice", async () => {
    const { invoice } = await insertVoidInvoice(db, ownerA.id, clientA.id);

    expect(await settle(invoice.id, { received: 250000, paidAt: PAID_AT })).toEqual(invoice);
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it("refuses a draft: INVOICE_INVALID_STATE", async () => {
    const { invoice } = await insertInvoice(db, ownerA.id, clientA.id);

    await expect(settle(invoice.id, { received: 0, paidAt: null })).rejects.toMatchObject({
      code: "INVOICE_INVALID_STATE",
      status: 409,
    });
    expect(await reload(invoice.id)).toEqual(invoice);
  });

  it("answers NOT_FOUND to another owner", async () => {
    const ownerB = await insertVerifiedUser(db);
    const { invoice } = await insertOpenInvoice(db, ownerA.id, clientA.id);
    const notFound = { code: "NOT_FOUND", status: 404 };

    await expect(
      db.transaction((tx) => service.lockForPayment(tx, ownerB.id, invoice.id)),
    ).rejects.toMatchObject(notFound);
    await expect(
      settle(invoice.id, { received: 204250, paidAt: PAID_AT }, ownerB.id),
    ).rejects.toMatchObject(notFound);
    expect(await reload(invoice.id)).toEqual(invoice);
  });
});
