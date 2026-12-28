import type { Page } from "@/core/http/index.js";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import type {
  ListPaymentsResponse,
  PaymentResponse,
  RecordPaymentResponse,
} from "./payments.schemas.js";
import type { PaymentRow } from "./payments.tables.js";

export interface RecordedPayment {
  payment: PaymentRow;
  invoice: InvoiceRow;
}

export const toPaymentResponse = (payment: PaymentRow): PaymentResponse => ({
  id: payment.id,
  invoiceId: payment.invoiceId,
  provider: payment.provider,
  method: payment.method,
  amount: payment.amount,
  currency: payment.currency,
  paidAt: payment.paidAt.toISOString(),
  reference: payment.reference,
  note: payment.note,
  createdAt: payment.createdAt.toISOString(),
});

export const toRecordPaymentResponse = ({
  payment,
  invoice,
}: RecordedPayment): RecordPaymentResponse => ({
  payment: toPaymentResponse(payment),
  invoice: {
    id: invoice.id,
    status: invoice.status,
    amountPaid: invoice.amountPaid,
    amountDue: invoice.amountDue,
    paidAt: invoice.paidAt?.toISOString() ?? null,
  },
});

export const toPaymentListResponse = (page: Page<PaymentRow>): ListPaymentsResponse => ({
  data: page.data.map(toPaymentResponse),
  nextCursor: page.nextCursor,
});
