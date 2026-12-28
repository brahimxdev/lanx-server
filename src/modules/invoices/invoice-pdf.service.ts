import { buffer } from "node:stream/consumers";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database } from "@/core/database/database.types.js";
import { PdfRenderer } from "@/core/pdf/index.js";
import { InjectProducer, type QueueProducer } from "@/core/queues/index.js";
import type { CurrencyCode } from "@/core/reference/index.js";
import { getPurpose } from "@/core/storage/index.js";
import { todayIn } from "@/core/time/index.js";
import { FilesService } from "@/modules/files/files.service.js";
import { SystemFilesService } from "@/modules/files/system-files.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { InvoiceMailService, invoicePdfFileName } from "./invoice-mail.service.js";
import { invoicingQueue, type InvoicingQueue } from "./invoices.queue.js";
import { InvoicesRepository } from "./invoices.repository.js";
import type { InvoiceLineItemRow, InvoiceRow } from "./invoices.tables.js";
import { type InvoicePdfView, renderInvoicePdf } from "./templates/invoice.pdf.js";

export const RECONCILE_PDF_AFTER_MS = 15 * 60_000;
export const RECONCILE_PDF_BATCH = 100;

export class InvoicePdfTooLargeError extends Error {
  constructor(invoiceId: string, sizeBytes: number, maxBytes: number) {
    super(`PDF of invoice ${invoiceId} is ${sizeBytes} bytes, over the ${maxBytes}-byte cap`);
    this.name = "InvoicePdfTooLargeError";
  }
}

// Worker only: needs SystemFilesService and PdfRenderer, which the api doesn't load.
@Injectable()
export class InvoicePdfService {
  private readonly logger = new Logger(InvoicePdfService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly invoicesRepository: InvoicesRepository,
    private readonly filesService: FilesService,
    private readonly systemFiles: SystemFilesService,
    private readonly usersService: UsersService,
    private readonly activityRecorder: ActivityRecorder,
    private readonly pdfRenderer: PdfRenderer,
    private readonly invoiceMail: InvoiceMailService,
    @InjectProducer(invoicingQueue) private readonly producer: QueueProducer<InvoicingQueue>,
  ) {}

  async render(invoiceId: string, signal?: AbortSignal): Promise<void> {
    const invoice = await this.invoicesRepository.findByIdForSystem(invoiceId);
    if (!invoice || (invoice.status !== "open" && invoice.status !== "paid")) {
      this.logger.log("Invoice gone or not open or paid, nothing to render", { invoiceId });
      return;
    }
    if (invoice.pdfFileId === null) await this.renderAndAttach(invoice, signal);
    await this.invoiceMail.sendToClient(invoiceId);
  }

  async reconcile(now: Date): Promise<void> {
    const pending = await this.invoicesRepository.findSentWithoutPdf(
      new Date(now.getTime() - RECONCILE_PDF_AFTER_MS),
      RECONCILE_PDF_BATCH,
    );
    if (pending.length === 0) return;

    await this.producer.enqueueBulk(
      pending.map(({ id }) => ({
        name: "render-invoice-pdf" as const,
        data: { invoiceId: id },
        options: { idempotencyKey: id },
      })),
    );
    this.logger.log("Re-enqueued invoice PDFs", { count: pending.length });
  }

  private async renderAndAttach(invoice: InvoiceRow, signal?: AbortSignal): Promise<void> {
    const { id, ownerId } = invoice;
    const lines = await this.invoicesRepository.findLinesForOwner(ownerId, id);
    const view = this.viewOf(invoice, lines, {
      timeZone: await this.usersService.getTimezone(ownerId),
      logoDataUri: await this.logoOf(invoice),
    });

    const body = await this.pdfRenderer.render(renderInvoicePdf(view), signal ? { signal } : {});
    const { maxBytes } = getPurpose("invoice_pdf");
    if (body.length > maxBytes) throw new InvoicePdfTooLargeError(id, body.length, maxBytes);

    const { fileId } = await this.systemFiles.storeSystemFile({
      ownerId,
      purpose: "invoice_pdf",
      body,
      contentType: "application/pdf",
      fileName: invoicePdfFileName(invoice.number),
    });

    const attached = await this.db.transaction(async (tx) => {
      const updated = await this.invoicesRepository.setPdfIfAbsent(tx, id, fileId);
      if (!updated) return false;
      await this.filesService.claim(tx, {
        ownerId,
        fileId,
        purpose: "invoice_pdf",
        ref: { type: "invoice", id },
      });
      await this.activityRecorder.record(tx, {
        ownerId,
        subjectType: "invoice",
        subjectId: id,
        action: "invoice.pdf_generated",
        actor: "system",
      });
      return true;
    });

    if (!attached) {
      await this.db.transaction((tx) => this.filesService.release(tx, { ownerId, fileId }));
      this.logger.log("Invoice voided or PDF already attached, released ours", {
        ownerId,
        invoiceId: id,
        fileId,
      });
      return;
    }
    this.logger.log("Invoice PDF attached", { ownerId, invoiceId: id, fileId });
  }

  private async logoOf(invoice: InvoiceRow): Promise<string | null> {
    const logoFileId = invoice.senderSnapshot?.logoFileId;
    if (!logoFileId) return null;
    try {
      const file = await this.filesService.getFile(invoice.ownerId, logoFileId);
      const bytes = await buffer(await this.systemFiles.openReadStream(logoFileId));
      const contentType = file.contentType ?? file.declaredContentType;
      return `data:${contentType};base64,${bytes.toString("base64")}`;
    } catch (err) {
      this.logger.warn("Logo left out of the invoice PDF", {
        invoiceId: invoice.id,
        logoFileId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private viewOf(
    invoice: InvoiceRow,
    lines: readonly InvoiceLineItemRow[],
    { timeZone, logoDataUri }: { timeZone: string; logoDataUri: string | null },
  ): InvoicePdfView {
    const { id, clientSnapshot, senderSnapshot, sentAt, dueOn } = invoice;
    if (!clientSnapshot || !senderSnapshot || !sentAt || !dueOn) {
      throw new Error(`Sent invoice ${id} is missing its snapshots or dates`);
    }
    return {
      number: invoice.number,
      issuedOn: todayIn(timeZone, sentAt),
      dueOn,
      currency: invoice.currency as CurrencyCode,
      lines: lines.map((line) => ({
        description: line.description,
        quantity: Number(line.quantity),
        unitAmount: line.unitAmount,
        amount: line.amount,
      })),
      subtotal: invoice.subtotal,
      discount: invoice.discount,
      taxRateBps: invoice.taxRateBps,
      tax: invoice.tax,
      total: invoice.total,
      notes: invoice.notes,
      client: clientSnapshot,
      sender: senderSnapshot,
      logoDataUri,
    };
  }
}
