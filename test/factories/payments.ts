import type { DbExecutor } from "@/core/database/database.types.js";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import type { NewPayment } from "@/modules/payments/payments.repository.js";
import {
  type NewPaymentAccountRow,
  type NewPaymentCheckoutRow,
  type NewPaymentRow,
  type PaymentAccountRow,
  type PaymentCheckoutRow,
  type PaymentRow,
  paymentAccounts,
  paymentCheckouts,
  payments,
} from "@/modules/payments/payments.tables.js";

type PaidInvoice = Pick<InvoiceRow, "id" | "ownerId" | "currency">;

export const buildPayment = (
  invoice: PaidInvoice,
  overrides: Partial<NewPaymentRow> = {},
): NewPayment => ({
  provider: "manual",
  method: "bank_transfer",
  amount: 50000,
  currency: invoice.currency,
  paidAt: new Date("2026-12-30T12:00:00.000Z"),
  reference: "TRF-8841",
  note: null,
  ...overrides,
  ownerId: invoice.ownerId,
  invoiceId: invoice.id,
});

// Inserts the row only: the caller sets the invoice's amountPaid and amountDue to match.
export const insertPayment = async (
  db: DbExecutor,
  invoice: PaidInvoice,
  overrides: Partial<NewPaymentRow> = {},
): Promise<PaymentRow> => {
  const [payment] = await db.insert(payments).values(buildPayment(invoice, overrides)).returning();
  if (!payment) throw new Error("insertPayment returned no row");
  return payment;
};

let sequence = 0;

export const insertPaymentAccount = async (
  db: DbExecutor,
  ownerId: string,
  overrides: Partial<NewPaymentAccountRow> = {},
): Promise<PaymentAccountRow> => {
  const [account] = await db
    .insert(paymentAccounts)
    .values({
      providerAccountId: `acct_${++sequence}`,
      country: "NG",
      entityType: "individual",
      ...overrides,
      ownerId,
    })
    .returning();
  if (!account) throw new Error("insertPaymentAccount returned no row");
  return account;
};

export const insertPaymentCheckout = async (
  db: DbExecutor,
  invoice: PaidInvoice,
  account: Pick<PaymentAccountRow, "id">,
  overrides: Partial<NewPaymentCheckoutRow> = {},
): Promise<PaymentCheckoutRow> => {
  const attempt = overrides.attempt ?? 1;
  const providerCheckoutId = `chk_${++sequence}`;
  const [checkout] = await db
    .insert(paymentCheckouts)
    .values({
      attempt,
      reference: `lanx-inv-${invoice.id}-${attempt}`,
      providerCheckoutId,
      status: "open",
      amount: 50000,
      currency: invoice.currency,
      url: `https://checkout.example.test/${providerCheckoutId}`,
      expiresAt: new Date("2026-12-31T12:00:00.000Z"),
      ...overrides,
      ownerId: invoice.ownerId,
      invoiceId: invoice.id,
      paymentAccountId: account.id,
    })
    .returning();
  if (!checkout) throw new Error("insertPaymentCheckout returned no row");
  return checkout;
};

export const insertBachsPayment = async (
  db: DbExecutor,
  invoice: PaidInvoice,
  checkout: Pick<PaymentCheckoutRow, "id">,
  overrides: Partial<NewPaymentRow> = {},
): Promise<PaymentRow> =>
  insertPayment(db, invoice, {
    provider: "bachs",
    method: "card",
    reference: null,
    providerChargeId: `ch_${++sequence}`,
    providerUpdatedAt: new Date("2026-12-30T12:00:00.000Z"),
    ...overrides,
    checkoutId: checkout.id,
  });
