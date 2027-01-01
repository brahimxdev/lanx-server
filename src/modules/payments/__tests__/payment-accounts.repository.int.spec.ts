import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { insertPaymentAccount } from "../../../../test/factories/payments.js";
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
import { PaymentAccountsRepository } from "../payment-accounts.repository.js";
import { type NewPaymentAccountRow, paymentAccounts } from "../payments.tables.js";

describe("PaymentAccountsRepository", () => {
  let db: TestDatabase;
  let repository: PaymentAccountsRepository;
  let ownerId: string;
  let strangerId: string;

  beforeAll(() => {
    db = connectTestDatabase();
    repository = new PaymentAccountsRepository(db);
  });

  afterAll(async () => {
    await closeTestDatabase(db);
  });

  beforeEach(async () => {
    await truncateAllTables(db);
    ownerId = (await insertUser(db)).id;
    strangerId = (await insertUser(db)).id;
  });

  it.each<[string, Partial<NewPaymentAccountRow>]>([
    ["payment_accounts_country_check", { country: "ng" }],
    ["payment_accounts_provider_account_id_length_check", { providerAccountId: "x".repeat(101) }],
  ])("%s rejects %j", async (constraint, overrides) => {
    await expectCheckViolation(insertPaymentAccount(db, ownerId, overrides), constraint);
  });

  it("keeps one account per owner", async () => {
    const input = { ownerId, country: "NG", entityType: "individual" } as const;

    const created = await repository.insert(db, input);

    expect(created).toMatchObject({
      providerAccountId: null,
      capabilities: {},
      requirementsDue: false,
      collectionReadyAt: null,
      syncedAt: null,
    });
    expect(await repository.insert(db, { ...input, country: "GH" })).toBeNull();
    expect(await repository.findForOwner(ownerId)).toEqual(created);
    await expectUniqueViolation(insertPaymentAccount(db, ownerId), "payment_accounts_owner_id_key");
  });

  it("refuses a provider account two owners would share, but not two that have none", async () => {
    await insertPaymentAccount(db, ownerId, { providerAccountId: "acct_shared" });
    await expectUniqueViolation(
      insertPaymentAccount(db, strangerId, { providerAccountId: "acct_shared" }),
      "payment_accounts_provider_account_id_key",
    );

    await db.delete(paymentAccounts);
    await insertPaymentAccount(db, ownerId, { providerAccountId: null });
    await insertPaymentAccount(db, strangerId, { providerAccountId: null });
    expect(await db.$count(paymentAccounts)).toBe(2);
  });

  it("sets the provider account once, for its owner only", async () => {
    await insertPaymentAccount(db, ownerId, { providerAccountId: null });

    expect(await repository.setProviderAccountIdForOwner(db, strangerId, "acct_x")).toBeNull();
    expect(await repository.setProviderAccountIdForOwner(db, ownerId, "acct_1")).toMatchObject({
      ownerId,
      providerAccountId: "acct_1",
    });
    expect(await repository.setProviderAccountIdForOwner(db, ownerId, "acct_2")).toBeNull();
    expect((await repository.findForOwner(ownerId))?.providerAccountId).toBe("acct_1");
  });

  it("deletes only its owner's account, and only before Bachs has created it", async () => {
    const created = await insertPaymentAccount(db, ownerId, { providerAccountId: "acct_1" });
    const pending = await insertPaymentAccount(db, strangerId, { providerAccountId: null });

    await repository.deleteUncreatedForOwner(db, ownerId, created.id);
    await repository.deleteUncreatedForOwner(db, ownerId, pending.id);
    expect(await db.$count(paymentAccounts)).toBe(2);

    await repository.deleteUncreatedForOwner(db, strangerId, pending.id);
    expect(await repository.findForOwner(strangerId)).toBeNull();
  });

  it("applies a sync unless a read that started later is stored", async () => {
    await insertPaymentAccount(db, ownerId, { providerAccountId: "acct_1" });
    const first = new Date("2026-12-30T10:00:00.123Z");
    const later = new Date("2026-12-30T11:00:00.000Z");
    const ready = {
      capabilities: { crypto_payments: "active" },
      requirementsDue: false,
      collectionReady: true,
      readStartedAt: first,
    };

    expect(await repository.applySync(db, "acct_1", ready)).toMatchObject({
      capabilities: { crypto_payments: "active" },
      collectionReadyAt: first,
      syncedAt: first,
    });
    const lost = { ...ready, capabilities: {}, requirementsDue: true, collectionReady: false };
    expect(
      await repository.applySync(db, "acct_1", { ...lost, readStartedAt: later }),
    ).toMatchObject({ requirementsDue: true, collectionReadyAt: first, syncedAt: later });
    expect(await repository.applySync(db, "acct_1", ready)).toBeNull();
    expect(await repository.applySync(db, "acct_2", ready)).toBeNull();
    expect(await repository.findForOwner(ownerId)).toMatchObject({ syncedAt: later });
  });

  it("finds by owner and by provider account", async () => {
    const account = await insertPaymentAccount(db, ownerId, { providerAccountId: "acct_1" });

    expect(await repository.findForOwner(ownerId)).toEqual(account);
    expect(await repository.findForOwner(strangerId)).toBeNull();
    expect(await repository.findByProviderAccountId("acct_1")).toEqual(account);
    expect(await repository.findByProviderAccountId("acct_2")).toBeNull();
  });
});
