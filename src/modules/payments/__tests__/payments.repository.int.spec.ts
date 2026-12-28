import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getPgError, PgErrorCode } from "@/core/database/errors/pg-errors.js";
import { type InvoiceRow, invoices } from "@/modules/invoices/invoices.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import { buildPayment, insertPayment } from "../../../../test/factories/payments.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { PaymentsRepository } from "../payments.repository.js";
import { type NewPaymentRow, payments } from "../payments.tables.js";

const expectViolation = async (promise: Promise<unknown>, code: string, constraint: string) => {
  const err = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(err, `expected ${constraint} to reject the write`).toBeDefined();
  expect(getPgError(err)).toMatchObject({ code, constraint });
};

describe("PaymentsRepository", () => {
  let db: TestDatabase;
  let repository: PaymentsRepository;
  let invoice: InvoiceRow;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new PaymentsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    const owner = await insertUser(db);
    const client = await insertClient(db, owner.id);
    ({ invoice } = await insertOpenInvoice(db, owner.id, client.id));
  });

  it.each<[string, Partial<NewPaymentRow>]>([
    ["payments_amount_check", { amount: 0 }],
    ["payments_amount_check", { amount: -1 }],
    ["payments_currency_check", { currency: "usd" }],
    ["payments_reference_length_check", { reference: "x".repeat(201) }],
    ["payments_note_length_check", { note: "x".repeat(1001) }],
  ])("%s rejects %j", async (constraint, overrides) => {
    await expectViolation(
      repository.insert(db, buildPayment(invoice, overrides)),
      PgErrorCode.CheckViolation,
      constraint,
    );
  });

  it("accepts a reference and a note at their limits", async () => {
    const row = await repository.insert(
      db,
      buildPayment(invoice, { reference: "x".repeat(200), note: "x".repeat(1000) }),
    );

    expect(row.reference).toHaveLength(200);
  });

  it("refuses to delete an invoice that has a payment", async () => {
    await insertPayment(db, invoice);

    await expectViolation(
      Promise.resolve(db.delete(invoices).where(eq(invoices.id, invoice.id))),
      PgErrorCode.ForeignKeyViolation,
      "payments_invoice_id_invoices_id_fkey",
    );
    expect(await db.$count(payments)).toBe(1);
  });

  it("lists newest first, limit + 1, after the cursor", async () => {
    const first = await insertPayment(db, invoice);
    const second = await insertPayment(db, invoice);
    const third = await insertPayment(db, invoice);

    const list = (limit: number, after?: { id: string }) =>
      repository.listForOwner(invoice.ownerId, invoice.id, { limit, after });

    expect(await list(1)).toEqual([third, second]);
    expect(await list(5, { id: third.id })).toEqual([second, first]);
  });

  it("deletes once, returning the row, and only for its owner and invoice", async () => {
    const { invoice: other } = await insertOpenInvoice(db, invoice.ownerId, invoice.clientId);
    const stranger = await insertUser(db);
    const payment = await insertPayment(db, invoice);
    const remove = (ownerId: string, invoiceId: string) =>
      repository.deleteForOwner(db, ownerId, invoiceId, payment.id);

    expect(await remove(stranger.id, invoice.id)).toBeNull();
    expect(await remove(invoice.ownerId, other.id)).toBeNull();
    expect(await remove(invoice.ownerId, invoice.id)).toEqual(payment);
    expect(await remove(invoice.ownerId, invoice.id)).toBeNull();
  });
});
