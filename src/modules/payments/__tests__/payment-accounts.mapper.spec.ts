import { describe, expect, it } from "vitest";
import { toOnboardingLinkResponse, toPaymentAccountResponse } from "../payment-accounts.mapper.js";
import { onboardingLinkResponseSchema, paymentAccountResponseSchema } from "../payments.schemas.js";
import type { PaymentAccountRow } from "../payments.tables.js";

const AT = new Date("2026-12-28T10:00:00.000Z");
const account: PaymentAccountRow = {
  id: "0193b3f4-0000-7000-8000-000000000001",
  ownerId: "0193b3f4-0000-7000-8000-000000000002",
  providerAccountId: "acct_1",
  country: "NG",
  entityType: "individual",
  capabilities: { ngn_card_payments: "active", usd_card_payments: "pending", payouts: "active" },
  requirementsDue: false,
  collectionReadyAt: AT,
  syncedAt: AT,
  createdAt: AT,
  updatedAt: AT,
};
const NOT_CONNECTED = {
  status: "not_connected",
  country: null,
  entityType: null,
  collectableCurrencies: [],
  payoutsActive: false,
  requirementsDue: false,
  syncedAt: null,
};

describe("toPaymentAccountResponse", () => {
  it("returns exactly the documented fields", () => {
    const response = toPaymentAccountResponse(account);
    expect(response).toEqual({
      status: "active",
      country: "NG",
      entityType: "individual",
      collectableCurrencies: ["NGN"],
      payoutsActive: true,
      requirementsDue: false,
      syncedAt: "2026-12-28T10:00:00.000Z",
    });
    expect(paymentAccountResponseSchema.parse(response)).toEqual(response);
  });

  it("is empty without an account, or before Bachs has created it", () => {
    expect(toPaymentAccountResponse(null)).toEqual(NOT_CONNECTED);
    expect(toPaymentAccountResponse({ ...account, providerAccountId: null })).toEqual(
      NOT_CONNECTED,
    );
  });
});

it("maps an onboarding link", () => {
  const response = toOnboardingLinkResponse({ url: "https://connect.example/1", expiresAt: AT });
  expect(response).toEqual({
    url: "https://connect.example/1",
    expiresAt: "2026-12-28T10:00:00.000Z",
  });
  expect(onboardingLinkResponseSchema.parse(response)).toEqual(response);
});
