import { describe, expect, it } from "vitest";
import { accountStatus, type AccountState } from "../domain/account-status.js";

const READY = new Date("2026-12-28T10:00:00.000Z");
const active = { usd_card_payments: "active" };
const account = (overrides: Partial<AccountState>): AccountState => ({
  providerAccountId: "acct_1",
  capabilities: {},
  requirementsDue: false,
  collectionReadyAt: null,
  ...overrides,
});

describe("accountStatus", () => {
  it.each<[string, string, AccountState | null]>([
    ["not_connected", "there is no row", null],
    [
      "not_connected",
      "Bachs has no account yet, whatever else is set",
      account({ providerAccountId: null, capabilities: active, collectionReadyAt: READY }),
    ],
    ["active", "it can collect and owes nothing", account({ capabilities: active })],
    [
      "action_required",
      "it can collect but owes something",
      account({ capabilities: active, requirementsDue: true, collectionReadyAt: READY }),
    ],
    ["action_required", "it lost collection", account({ collectionReadyAt: READY })],
    ["onboarding", "it was never ready", account({ requirementsDue: true })],
    ["onboarding", "only payouts are active", account({ capabilities: { payouts: "active" } })],
  ])("is %s when %s", (status, _, state) => {
    expect(accountStatus(state)).toBe(status);
  });
});
