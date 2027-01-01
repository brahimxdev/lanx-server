import type { CurrencyCode } from "@/core/reference/currencies.js";
import type { PaymentMethod } from "./payment.js";

export type Capabilities = Readonly<Record<string, string>>;

interface CollectionRoute {
  readonly capability: string;
  readonly currencies: readonly CurrencyCode[];
  readonly method: PaymentMethod;
  readonly providerType: (currency: CurrencyCode) => string;
}

export interface OnlinePaymentMethod {
  readonly method: PaymentMethod;
  /** What Bachs calls it in `payment_method_types`. */
  readonly providerType: string;
}

// Without MWK: Bachs lists it but refuses to collect it.
export const MOBILE_MONEY_CURRENCIES: readonly CurrencyCode[] = [
  "GHS",
  "KES",
  "TZS",
  "UGX",
  "XAF",
  "XOF",
  "RWF",
  "ZMW",
];

const ROUTES: readonly CollectionRoute[] = [
  {
    capability: "usd_card_payments",
    currencies: ["USD", "GBP", "EUR", "CAD", "AUD"],
    method: "card",
    providerType: () => "USD_CARD",
  },
  {
    capability: "crypto_payments",
    currencies: ["USD"],
    method: "crypto",
    providerType: () => "CRYPTO",
  },
  {
    capability: "ngn_card_payments",
    currencies: ["NGN"],
    method: "card",
    providerType: () => "NGN_CARD",
  },
  {
    capability: "ngn_bank_transfer_payments",
    currencies: ["NGN"],
    method: "bank_transfer",
    providerType: () => "NGN_BANK_TRANSFER",
  },
  {
    capability: "mobile_money_payments",
    currencies: MOBILE_MONEY_CURRENCIES,
    method: "mobile_money",
    providerType: (currency) => `MOMO_${currency}`,
  },
];

const activeRoutes = (capabilities: Capabilities): readonly CollectionRoute[] =>
  ROUTES.filter(({ capability }) => capabilities[capability] === "active");

export const canCollect = (capabilities: Capabilities): boolean =>
  activeRoutes(capabilities).length > 0;

export const collectableCurrencies = (capabilities: Capabilities): CurrencyCode[] => [
  ...new Set(activeRoutes(capabilities).flatMap(({ currencies }) => currencies)),
];

export const paymentMethodsFor = (
  currency: CurrencyCode,
  capabilities: Capabilities,
): OnlinePaymentMethod[] =>
  activeRoutes(capabilities)
    .filter(({ currencies }) => currencies.includes(currency))
    .map(({ method, providerType }) => ({ method, providerType: providerType(currency) }));
