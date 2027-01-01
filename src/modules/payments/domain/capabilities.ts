import { type CountryCode, defaultCurrencyFor } from "@/core/reference/countries.js";
import { type Capabilities, MOBILE_MONEY_CURRENCIES } from "./payment-methods.js";

const usesMobileMoney = (country: CountryCode): boolean => {
  const currency = defaultCurrencyFor(country);
  return currency !== null && MOBILE_MONEY_CURRENCIES.includes(currency);
};

export const capabilitiesToRequest = (country: CountryCode): string[] => [
  "usd_card_payments",
  "crypto_payments",
  ...(country === "NG" ? ["ngn_card_payments", "ngn_bank_transfer_payments"] : []),
  ...(usesMobileMoney(country) ? ["mobile_money_payments"] : []),
];

export const needsInternationalPayouts = (country: CountryCode): boolean => country !== "NG";

export const payoutsActive = (capabilities: Capabilities): boolean =>
  capabilities.payouts === "active";
