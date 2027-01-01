import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import {
  insertBachsPayment,
  insertPaymentAccount,
  insertPaymentCheckout,
} from "../../../../test/factories/payments.js";
import { insertUser } from "../../../../test/factories/users.js";
import {
  expectCheckViolation,
  expectUniqueViolation,
} from "../../../../test/helpers/pg-violation.js";
import {
  closeTestDatabase,
  connectTestDatabase,
  type TestDatabase,
  truncateAllTables,
} from "../../../../test/setup/database.js";
import {
  type NewPaymentDispute,
  type NewPaymentRefund,
  PaymentReturnsRepository,
} from "../payment-returns.repository.js";
import { type PaymentRow, paymentDisputes, paymentRefunds, payments } from "../payments.tables.js";

const at = (time: string) => new Date(`2026-12-30T${time}:00.000Z`);

describe("PaymentReturnsRepository", () => {
  let db: TestDatabase;
  let repository: PaymentReturnsRepository;
  let payment: PaymentRow;
  let strangerPayment: PaymentRow;

  const insertPaymentForNewOwner = async () => {
    const owner = await insertUser(db);
    const client = await insertClient(db, owner.id);
    const { invoice } = await insertOpenInvoice(db, owner.id, client.id);
    const account = await insertPaymentAccount(db, owner.id);
    const checkout = await insertPaymentCheckout(db, invoice, account);
    return insertBachsPayment(db, invoice, checkout);
  };

  const buildRefund = (overrides: Partial<NewPaymentRefund> = {}): NewPaymentRefund => ({
    ownerId: payment.ownerId,
    paymentId: payment.id,
    providerRefundId: "re_1",
    status: "processing",
    amount: 1000,
    currency: "USD",
    completedAt: null,
    ...overrides,
  });

  const buildDispute = (overrides: Partial<NewPaymentDispute> = {}): NewPaymentDispute => ({
    ownerId: payment.ownerId,
    paymentId: payment.id,
    providerDisputeId: "dp_1",
    status: "needs_response",
    amount: 1000,
    currency: "USD",
    reason: "fraudulent",
    responseDeadlineAt: at("20:00"),
    providerUpdatedAt: at("12:00"),
    ...overrides,
  });

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new PaymentReturnsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    payment = await insertPaymentForNewOwner();
    strangerPayment = await insertPaymentForNewOwner();
  });

  describe("refunds", () => {
    it.each<[string, Partial<NewPaymentRefund>]>([
      ["payment_refunds_amount_check", { amount: 0 }],
      ["payment_refunds_currency_check", { currency: "usd" }],
      ["payment_refunds_provider_refund_id_length_check", { providerRefundId: "x".repeat(101) }],
    ])("%s rejects an invalid refund", async (constraint, overrides) => {
      await expectCheckViolation(repository.upsertRefund(db, buildRefund(overrides)), constraint);
    });

    it("keeps provider refund ids unique", async () => {
      await db.insert(paymentRefunds).values(buildRefund());

      await expectUniqueViolation(
        Promise.resolve(db.insert(paymentRefunds).values(buildRefund())),
        "payment_refunds_provider_refund_id_key",
      );
    });

    it("updates a processing refund, then never changes it once final", async () => {
      const first = await repository.upsertRefund(db, buildRefund());
      const succeeded = buildRefund({ status: "succeeded", amount: 900, completedAt: at("13:00") });

      const final = await repository.upsertRefund(db, succeeded);

      expect(final).toMatchObject({ ...succeeded, id: first?.id });
      expect(final?.updatedAt.getTime()).toBeGreaterThan(first!.updatedAt.getTime());
      expect(await repository.upsertRefund(db, succeeded)).toBeNull();
      expect(await repository.upsertRefund(db, buildRefund({ status: "failed" }))).toBeNull();
      expect(await repository.listRefundsForOwner(payment.ownerId, [payment.id])).toEqual([final]);
    });

    it("stores a refund first seen in a final status", async () => {
      expect(await repository.upsertRefund(db, buildRefund({ status: "failed" }))).toMatchObject({
        status: "failed",
      });
    });
  });

  describe("disputes", () => {
    it.each<[string, Partial<NewPaymentDispute>]>([
      ["payment_disputes_amount_check", { amount: 0 }],
      ["payment_disputes_currency_check", { currency: "usd" }],
      ["payment_disputes_provider_dispute_id_length_check", { providerDisputeId: "x".repeat(101) }],
      ["payment_disputes_reason_length_check", { reason: "x".repeat(201) }],
    ])("%s rejects an invalid dispute", async (constraint, overrides) => {
      await expectCheckViolation(repository.upsertDispute(db, buildDispute(overrides)), constraint);
    });

    it("keeps provider dispute ids unique", async () => {
      await db.insert(paymentDisputes).values(buildDispute());

      await expectUniqueViolation(
        Promise.resolve(db.insert(paymentDisputes).values(buildDispute())),
        "payment_disputes_provider_dispute_id_key",
      );
    });

    it("follows Bachs in any order of statuses, and ignores older data", async () => {
      const first = await repository.upsertDispute(db, buildDispute());
      const lost = buildDispute({ status: "lost", providerUpdatedAt: at("13:00") });
      const won = buildDispute({
        status: "won",
        reason: null,
        responseDeadlineAt: null,
        providerUpdatedAt: at("14:00"),
      });

      expect(await repository.upsertDispute(db, lost)).toMatchObject({ ...lost, id: first?.id });
      const latest = await repository.upsertDispute(db, won);
      expect(latest).toMatchObject({ ...won, id: first?.id });
      expect(await repository.upsertDispute(db, lost)).toBeNull();
      expect(await repository.listDisputesForOwner(payment.ownerId, [payment.id])).toEqual([
        latest,
      ]);
    });
  });

  it("never returns or changes another owner's refunds and disputes", async () => {
    const refund = await repository.upsertRefund(db, buildRefund());
    const dispute = await repository.upsertDispute(db, buildDispute());
    const theirs = { ownerId: strangerPayment.ownerId, paymentId: strangerPayment.id };
    const ids = [payment.id, strangerPayment.id];

    expect(
      await repository.upsertRefund(db, buildRefund({ ...theirs, status: "succeeded" })),
    ).toBeNull();
    expect(
      await repository.upsertDispute(
        db,
        buildDispute({ ...theirs, status: "lost", providerUpdatedAt: at("15:00") }),
      ),
    ).toBeNull();

    expect(await repository.listRefundsForOwner(strangerPayment.ownerId, ids)).toEqual([]);
    expect(await repository.listDisputesForOwner(strangerPayment.ownerId, ids)).toEqual([]);
    expect(await repository.listRefundsForOwner(payment.ownerId, ids)).toEqual([refund]);
    expect(await repository.listDisputesForOwner(payment.ownerId, ids)).toEqual([dispute]);
  });

  it("lists nothing for no payments", async () => {
    expect(await repository.listRefundsForOwner(payment.ownerId, [])).toEqual([]);
    expect(await repository.listDisputesForOwner(payment.ownerId, [])).toEqual([]);
  });

  it("removes refunds and disputes with their payment", async () => {
    await repository.upsertRefund(db, buildRefund());
    await repository.upsertDispute(db, buildDispute());

    await db.delete(payments).where(eq(payments.id, payment.id));

    expect(await db.$count(paymentRefunds)).toBe(0);
    expect(await db.$count(paymentDisputes)).toBe(0);
  });
});
