import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MoneyRangeError } from "@/core/money/index.js";
import { type InvoiceRow, invoices } from "@/modules/invoices/invoices.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import {
  buildPayment,
  insertBachsPayment,
  insertPayment,
  insertPaymentAccount,
  insertPaymentCheckout,
} from "../../../../test/factories/payments.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  expectCheckViolation,
  expectForeignKeyViolation,
  expectUniqueViolation,
} from "../../../../test/helpers/pg-violation.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import { type NewBachsPayment, PaymentsRepository } from "../payments.repository.js";
import { type NewPaymentRow, type PaymentCheckoutRow, payments } from "../payments.tables.js";

const at = (time: string) => new Date(`2026-12-30T${time}:00.000Z`);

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
    await expectCheckViolation(repository.insert(db, buildPayment(invoice, overrides)), constraint);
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

    await expectForeignKeyViolation(
      Promise.resolve(db.delete(invoices).where(eq(invoices.id, invoice.id))),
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

  describe("Bachs payments", () => {
    let checkout: PaymentCheckoutRow;

    const buildCharge = (overrides: Partial<NewBachsPayment> = {}): NewBachsPayment => ({
      ownerId: invoice.ownerId,
      invoiceId: invoice.id,
      method: "bank_transfer",
      amount: 30000,
      currency: "USD",
      paidAt: at("12:00"),
      providerChargeId: "ch_1",
      checkoutId: checkout.id,
      providerUpdatedAt: at("12:00"),
      ...overrides,
    });

    const sum = (ownerId = invoice.ownerId) =>
      repository.sumReceivedForOwner(db, ownerId, invoice.id);

    beforeEach(async () => {
      const account = await insertPaymentAccount(db, invoice.ownerId);
      checkout = await insertPaymentCheckout(db, invoice, account);
    });

    it.each<[string, () => Partial<NewPaymentRow>]>([
      ["a manual payment with a charge", () => ({ providerChargeId: "ch_1" })],
      ["a manual payment with a checkout", () => ({ checkoutId: checkout.id })],
      ["a Bachs payment without a charge", () => ({ provider: "bachs", checkoutId: checkout.id })],
      [
        "a Bachs payment without a checkout",
        () => ({ provider: "bachs", providerChargeId: "ch_1" }),
      ],
    ])("payments_provider_check rejects %s", async (_case, overrides) => {
      await expectCheckViolation(
        insertPayment(db, invoice, overrides()),
        "payments_provider_check",
      );
    });

    it.each<[string, Partial<NewPaymentRow>]>([
      ["payments_returned_check", { refundedAmount: -1 }],
      ["payments_returned_check", { lostAmount: -1 }],
      ["payments_returned_check", { amount: 100, refundedAmount: 60, lostAmount: 41 }],
      ["payments_provider_charge_id_length_check", { providerChargeId: "x".repeat(101) }],
    ])("%s rejects an invalid Bachs payment (%#)", async (constraint, overrides) => {
      await expectCheckViolation(insertBachsPayment(db, invoice, checkout, overrides), constraint);
    });

    it("keeps charge ids unique", async () => {
      await insertBachsPayment(db, invoice, checkout, { providerChargeId: "ch_1" });

      await expectUniqueViolation(
        insertBachsPayment(db, invoice, checkout, { providerChargeId: "ch_1" }),
        "payments_provider_charge_id_key",
      );
    });

    it("records a charge once, raises it on a top-up and ignores older data", async () => {
      const first = await repository.upsertByCharge(db, buildCharge());
      const topUp = buildCharge({
        amount: 50000,
        paidAt: at("13:00"),
        providerUpdatedAt: at("13:00"),
      });

      expect(first).toMatchObject({ provider: "bachs", refundedAmount: 0, lostAmount: 0 });
      const raised = await repository.upsertByCharge(db, topUp);
      expect(raised).toMatchObject({ ...topUp, id: first?.id });
      expect(raised!.updatedAt.getTime()).toBeGreaterThan(first!.updatedAt.getTime());

      expect(await repository.upsertByCharge(db, buildCharge())).toBeNull();
      expect(await repository.upsertByCharge(db, topUp)).toMatchObject({ amount: 50000 });
      expect(await db.$count(payments)).toBe(1);
    });

    it("keeps what was returned when a newer charge is applied", async () => {
      await insertBachsPayment(db, invoice, checkout, {
        providerChargeId: "ch_1",
        refundedAmount: 1000,
        lostAmount: 500,
      });

      expect(
        await repository.upsertByCharge(db, buildCharge({ providerUpdatedAt: at("14:00") })),
      ).toMatchObject({ amount: 30000, refundedAmount: 1000, lostAmount: 500 });
    });

    it("never changes another owner's charge", async () => {
      const payment = await repository.upsertByCharge(db, buildCharge());
      const stranger = await insertUser(db);

      expect(
        await repository.upsertByCharge(
          db,
          buildCharge({ ownerId: stranger.id, amount: 1, providerUpdatedAt: at("15:00") }),
        ),
      ).toBeNull();
      expect(await db.select().from(payments)).toEqual([payment]);
    });

    it("sums what is left of an invoice's payments, dated by the latest with money left", async () => {
      const { invoice: other } = await insertOpenInvoice(db, invoice.ownerId, invoice.clientId);
      await insertPayment(db, other, { amount: 7 });
      await insertPayment(db, invoice, { amount: 10000, paidAt: at("09:00") });
      await insertBachsPayment(db, invoice, checkout, {
        amount: 5000,
        refundedAmount: 1000,
        lostAmount: 500,
        paidAt: at("10:00"),
      });
      await insertBachsPayment(db, invoice, checkout, {
        amount: 5000,
        refundedAmount: 4000,
        lostAmount: 1000,
        paidAt: at("11:00"),
      });

      expect(await sum()).toEqual({ received: 13500, paidAt: at("10:00") });
    });

    it("reads sums beyond 32 bits exactly, and refuses one it can't hold", async () => {
      await insertPayment(db, invoice, { amount: 9_007_199_254_740_000 });
      await insertPayment(db, invoice, { amount: 991 });
      expect((await sum()).received).toBe(9_007_199_254_740_991);

      await insertPayment(db, invoice, { amount: 1 });
      await expect(sum()).rejects.toThrow(MoneyRangeError);
    });

    it("sums to nothing without payments, and for another owner", async () => {
      const nothing = { received: 0, paidAt: null };
      expect(await sum()).toEqual(nothing);

      await insertPayment(db, invoice);
      const stranger = await insertUser(db);
      expect(await sum(stranger.id)).toEqual(nothing);
    });
  });
});
