import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database, DbExecutor, Transaction } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { decodeCursor, encodeCursor, type Page, toPage } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import { InvoicesService } from "@/modules/invoices/invoices.service.js";
import type { InvoiceRow } from "@/modules/invoices/invoices.tables.js";
import { PaymentsErrors } from "./payments.errors.js";
import type { RecordedPayment } from "./payments.mapper.js";
import { PaymentsRepository } from "./payments.repository.js";
import type { ListPaymentsQuery, RecordPaymentRequest } from "./payments.schemas.js";
import type { PaymentRow } from "./payments.tables.js";

const SORT = "newest";

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly paymentsRepository: PaymentsRepository,
    private readonly invoicesService: InvoicesService,
    private readonly activityRecorder: ActivityRecorder,
    private readonly clock: Clock,
  ) {}

  async record(
    ownerId: string,
    invoiceId: string,
    body: RecordPaymentRequest,
  ): Promise<RecordedPayment> {
    const paidAt = new Date(body.paidAt);
    if (paidAt > this.clock.now()) {
      throw new AppException(PlatformErrors.VALIDATION_FAILED, {
        extensions: { errors: [{ path: "paidAt", message: "Must not be in the future" }] },
      });
    }

    const recorded = await this.db.transaction(async (tx) => {
      const current = await this.invoicesService.lockForPayment(tx, ownerId, invoiceId);
      this.invoicesService.assertCanRecordPayment(current, body.amount);
      const payment = await this.paymentsRepository.insert(tx, {
        ownerId,
        invoiceId,
        provider: "manual",
        method: body.method,
        amount: body.amount,
        currency: current.currency,
        paidAt,
        reference: body.reference || null,
        note: body.note || null,
      });
      const invoice = await this.settle(tx, ownerId, invoiceId);
      await this.recordActivity(tx, payment, "invoice.payment_recorded");
      return { payment, invoice };
    });
    this.logger.log("Payment recorded", {
      ownerId,
      invoiceId,
      paymentId: recorded.payment.id,
      invoiceStatus: recorded.invoice.status,
    });
    return recorded;
  }

  async list(
    ownerId: string,
    invoiceId: string,
    { limit, cursor }: ListPaymentsQuery,
  ): Promise<Page<PaymentRow>> {
    const after = cursor === undefined ? undefined : decodeCursor(cursor, SORT, null);
    await this.invoicesService.get(ownerId, invoiceId);
    const rows = await this.paymentsRepository.listForOwner(ownerId, invoiceId, {
      limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    return toPage(rows, limit, (last) => encodeCursor(SORT, { id: last.id }));
  }

  async remove(ownerId: string, invoiceId: string, paymentId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.invoicesService.lockForPayment(tx, ownerId, invoiceId);
      const payment = await this.paymentsRepository.deleteForOwner(
        tx,
        ownerId,
        invoiceId,
        paymentId,
      );
      if (!payment) {
        throw new AppException(PlatformErrors.NOT_FOUND, { detail: "Payment not found." });
      }
      if (payment.provider !== "manual") {
        throw new AppException(PaymentsErrors.PAYMENT_NOT_REMOVABLE);
      }
      await this.settle(tx, ownerId, invoiceId);
      await this.recordActivity(tx, payment, "invoice.payment_removed");
    });
    this.logger.log("Payment removed", { ownerId, invoiceId, paymentId });
  }

  private async settle(tx: Transaction, ownerId: string, invoiceId: string): Promise<InvoiceRow> {
    const total = await this.paymentsRepository.sumReceivedForOwner(tx, ownerId, invoiceId);
    return this.invoicesService.settle(tx, ownerId, invoiceId, total);
  }

  private async recordActivity(tx: DbExecutor, payment: PaymentRow, action: string): Promise<void> {
    await this.activityRecorder.record(tx, {
      ownerId: payment.ownerId,
      subjectType: "invoice",
      subjectId: payment.invoiceId,
      action,
      actor: "owner",
      data: { paymentId: payment.id, amount: payment.amount, method: payment.method },
    });
  }
}
