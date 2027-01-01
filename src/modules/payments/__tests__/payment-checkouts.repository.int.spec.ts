import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import { insertClient } from "../../../../test/factories/clients.js";
import { insertOpenInvoice } from "../../../../test/factories/invoices.js";
import {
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
import { allowedFrom, CHECKOUT_STATUSES, targetOf } from "../domain/checkout-status.js";
import { PaymentCheckoutsRepository } from "../payment-checkouts.repository.js";
import type { NewPaymentCheckoutRow, PaymentAccountRow } from "../payments.tables.js";

const UNOPENED = { providerCheckoutId: null, url: null, expiresAt: null } as const;

describe("PaymentCheckoutsRepository", () => {
  let db: TestDatabase;
  let repository: PaymentCheckoutsRepository;
  let invoice: InvoiceRow;
  let account: PaymentAccountRow;
  let strangerId: string;

  const insert = (overrides: Partial<NewPaymentCheckoutRow> = {}) =>
    insertPaymentCheckout(db, invoice, account, overrides);

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new PaymentCheckoutsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    const owner = await insertUser(db);
    const client = await insertClient(db, owner.id);
    ({ invoice } = await insertOpenInvoice(db, owner.id, client.id));
    account = await insertPaymentAccount(db, owner.id);
    strangerId = (await insertUser(db)).id;
  });

  it.each<[string, Partial<NewPaymentCheckoutRow>]>([
    ["payment_checkouts_attempt_check", { attempt: 0 }],
    ["payment_checkouts_amount_check", { amount: 0, platformFee: -1 }],
    ["payment_checkouts_currency_check", { currency: "usd" }],
    ["payment_checkouts_platform_fee_check", { platformFee: -1 }],
    ["payment_checkouts_platform_fee_check", { amount: 500, platformFee: 500 }],
    ["payment_checkouts_reference_length_check", { reference: "x".repeat(129) }],
    [
      "payment_checkouts_provider_checkout_id_length_check",
      { providerCheckoutId: "x".repeat(101) },
    ],
    ["payment_checkouts_url_length_check", { url: "x".repeat(2049) }],
    ["payment_checkouts_opened_check", { providerCheckoutId: null }],
    ["payment_checkouts_opened_check", { url: null }],
    ["payment_checkouts_opened_check", { expiresAt: null }],
  ])("%s rejects an invalid checkout (%#)", async (constraint, overrides) => {
    await expectCheckViolation(insert(overrides), constraint);
  });

  it.each(CHECKOUT_STATUSES)(
    "needs Bachs's answer in status %s unless it never opened",
    async (status) => {
      const write = insert({ ...UNOPENED, status });
      if (status === "creating" || status === "failed") {
        expect(await write).toMatchObject({ status, platformFee: 0 });
      } else {
        await expectCheckViolation(write, "payment_checkouts_opened_check");
      }
    },
  );

  it("keeps attempts, references and provider ids unique", async () => {
    await insert({ attempt: 1, reference: "ref-1", providerCheckoutId: "chk_a" });

    await expectUniqueViolation(
      insert({ attempt: 1, reference: "ref-2" }),
      "payment_checkouts_invoice_attempt_key",
    );
    await expectUniqueViolation(
      insert({ attempt: 2, reference: "ref-1" }),
      "payment_checkouts_reference_key",
    );
    await expectUniqueViolation(
      insert({ attempt: 2, providerCheckoutId: "chk_a" }),
      "payment_checkouts_provider_checkout_id_key",
    );
  });

  it("inserts a checkout in creating", async () => {
    const row = await repository.insert(db, {
      ownerId: invoice.ownerId,
      invoiceId: invoice.id,
      paymentAccountId: account.id,
      attempt: 1,
      reference: "ref-1",
      amount: 50000,
      currency: "USD",
    });

    expect(row).toMatchObject({ status: "creating", platformFee: 0, ...UNOPENED });
  });

  it("changes status only from an allowed one, and only for its owner", async () => {
    const { id } = await insert({ ...UNOPENED, status: "creating" });
    const opened = {
      status: targetOf("opened"),
      providerCheckoutId: "chk_a",
      url: "https://checkout.example.test/chk_a",
      expiresAt: new Date("2026-12-31T12:00:00.000Z"),
      nextCheckAt: new Date("2026-12-30T12:15:00.000Z"),
    };
    const open = (ownerId: string) =>
      repository.updateStatusForOwner(db, ownerId, id, allowedFrom("opened"), opened);

    expect(await open(strangerId)).toBeNull();
    expect(await open(invoice.ownerId)).toMatchObject({ id, ...opened });
    expect(await open(invoice.ownerId)).toBeNull();
  });

  it("finds the latest attempt of an invoice, for its owner only", async () => {
    expect(await repository.findLatestForOwner(invoice.ownerId, invoice.id)).toBeNull();
    const second = await insert({ attempt: 2 });
    await insert({ attempt: 1 });

    expect(await repository.findLatestForOwner(invoice.ownerId, invoice.id)).toEqual(second);
    expect(await repository.findLatestForOwner(strangerId, invoice.id)).toBeNull();
  });

  it("finds by provider id and by reference", async () => {
    const checkout = await insert({ reference: "ref-1", providerCheckoutId: "chk_a" });

    expect(await repository.findByProviderCheckoutId("chk_a")).toEqual(checkout);
    expect(await repository.findByProviderCheckoutId("chk_b")).toBeNull();
    expect(await repository.findByReference("ref-1")).toEqual(checkout);
    expect(await repository.findByReference("ref-2")).toBeNull();
  });
});
