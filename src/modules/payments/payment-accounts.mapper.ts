import type { ProviderLink } from "@/core/bachs/index.js";
import { accountStatus } from "./domain/account-status.js";
import { payoutsActive } from "./domain/capabilities.js";
import { collectableCurrencies } from "./domain/payment-methods.js";
import type { OnboardingLinkResponse, PaymentAccountResponse } from "./payments.schemas.js";
import type { PaymentAccountRow } from "./payments.tables.js";

const NOT_CONNECTED: PaymentAccountResponse = {
  status: "not_connected",
  country: null,
  entityType: null,
  collectableCurrencies: [],
  payoutsActive: false,
  requirementsDue: false,
  syncedAt: null,
};

export const toPaymentAccountResponse = (
  account: PaymentAccountRow | null,
): PaymentAccountResponse => {
  const status = accountStatus(account);
  if (!account || status === "not_connected") return NOT_CONNECTED;
  return {
    status,
    country: account.country,
    entityType: account.entityType,
    collectableCurrencies: collectableCurrencies(account.capabilities),
    payoutsActive: payoutsActive(account.capabilities),
    requirementsDue: account.requirementsDue,
    syncedAt: account.syncedAt?.toISOString() ?? null,
  };
};

export const toOnboardingLinkResponse = (link: ProviderLink): OnboardingLinkResponse => ({
  url: link.url,
  expiresAt: link.expiresAt.toISOString(),
});
