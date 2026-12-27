import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { ActivityRecorder } from "@/core/activity/index.js";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import type { FieldError } from "@/core/http/index.js";
import { MoneyRangeError, sumMinor } from "@/core/money/index.js";
import { DocumentNumbers } from "@/core/numbering/index.js";
import { Clock, todayIn } from "@/core/time/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { UsersService } from "@/modules/users/users.service.js";
import { problemsOf } from "./domain/invoice-sendability.js";
import { assertTransition } from "./domain/invoice-status.js";
import { computeLines, computeTotals, type LineInput } from "./domain/invoice-totals.js";
import { type InvoiceDetail, toDraftPatch } from "./invoices.mapper.js";
import { InvoicesRepository, type NewCustomLine } from "./invoices.repository.js";
import type {
  CreateInvoiceRequest,
  InvoiceLineInput,
  UpdateInvoiceRequest,
} from "./invoices.schemas.js";
import type { InvoiceLineItemRow, InvoiceRow } from "./invoices.tables.js";

const invoiceNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Invoice not found." });

interface Pricing {
  lines: readonly LineInput[];
  discount: number;
  taxRateBps: number;
}

interface Priced {
  lineAmounts: number[];
  totals: Pick<InvoiceRow, "subtotal" | "tax" | "total" | "amountDue">;
}

const tryMoney = <T>(compute: () => T, errors: FieldError[], path: string): T | undefined => {
  try {
    return compute();
  } catch (err) {
    if (!(err instanceof MoneyRangeError)) throw err;
    errors.push({ path, message: err.message });
    return undefined;
  }
};

// Checked here so the request fails with a field path, before a CHECK constraint would.
const price = ({ lines, discount, taxRateBps }: Pricing): Priced => {
  const errors: FieldError[] = [];
  const lineAmounts = lines.flatMap(
    (line, i) => tryMoney(() => computeLines([line]), errors, `lineItems.${i}`) ?? [],
  );
  const subtotal =
    errors.length === 0 ? tryMoney(() => sumMinor(lineAmounts), errors, "lineItems") : undefined;
  if (subtotal !== undefined && discount > subtotal) {
    errors.push({ path: "discount", message: "Must not exceed the subtotal" });
  }
  const totals =
    errors.length === 0
      ? tryMoney(() => computeTotals({ lineAmounts, discount, taxRateBps }), errors, "taxRateBps")
      : undefined;

  if (!totals) {
    throw new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });
  }
  return {
    lineAmounts,
    totals: {
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      amountDue: totals.total,
    },
  };
};

const toLineRows = (
  lines: readonly InvoiceLineInput[],
  amounts: readonly number[],
): NewCustomLine[] =>
  lines.map((line, i) => ({
    description: line.description,
    quantity: line.quantity.toFixed(3),
    unitAmount: line.unitAmount,
    amount: amounts[i] ?? 0,
  }));

interface InvoiceContent {
  invoice: InvoiceRow;
  lines: InvoiceLineItemRow[];
}

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly invoicesRepository: InvoicesRepository,
    private readonly clientsService: ClientsService,
    private readonly usersService: UsersService,
    private readonly documentNumbers: DocumentNumbers,
    private readonly activityRecorder: ActivityRecorder,
    private readonly clock: Clock,
  ) {}

  async create(ownerId: string, body: CreateInvoiceRequest): Promise<InvoiceDetail> {
    const saved = await this.db.transaction(async (tx) => {
      await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      const { lineAmounts, totals } = price({
        lines: body.lineItems,
        discount: body.discount,
        taxRateBps: body.taxRateBps,
      });
      const number = await this.documentNumbers.next(tx, ownerId, "invoice");

      const invoice = await this.invoicesRepository.insert(tx, {
        ownerId,
        number,
        clientId: body.clientId,
        projectId: null,
        currency: body.currency,
        discount: body.discount,
        taxRateBps: body.taxRateBps,
        dueOn: body.dueOn,
        notes: body.notes || null,
        ...totals,
      });
      const lines = await this.invoicesRepository.insertLines(
        tx,
        ownerId,
        invoice.id,
        toLineRows(body.lineItems, lineAmounts).map((line) => ({ ...line, kind: "custom" })),
      );
      await this.record(tx, invoice, "invoice.created");
      return { invoice, lines: lines ?? [] };
    });
    this.logger.log(`Invoice ${saved.invoice.id} created for owner ${ownerId}`);
    return this.toDetail(ownerId, saved);
  }

  async get(ownerId: string, id: string): Promise<InvoiceDetail> {
    const invoice = await this.invoicesRepository.findByIdForOwner(ownerId, id);
    if (!invoice) throw invoiceNotFound();
    const lines = await this.invoicesRepository.findLinesForOwner(ownerId, id);
    return this.toDetail(ownerId, { invoice, lines });
  }

  async update(ownerId: string, id: string, body: UpdateInvoiceRequest): Promise<InvoiceDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.invoicesRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw invoiceNotFound();
      assertTransition(current.status, "edit");

      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      }

      const storedLines = await this.invoicesRepository.findLinesForOwner(ownerId, id, tx);
      const { lineAmounts, totals } = price({
        lines: body.lineItems ?? storedLines,
        discount: body.discount ?? current.discount,
        taxRateBps: body.taxRateBps ?? current.taxRateBps,
      });

      const lines = body.lineItems
        ? await this.invoicesRepository.replaceCustomLines(
            tx,
            ownerId,
            id,
            toLineRows(body.lineItems, lineAmounts),
          )
        : storedLines;
      const invoice = await this.invoicesRepository.updateDraftForOwner(tx, ownerId, id, {
        ...toDraftPatch(body),
        ...totals,
      });
      if (!invoice) throw invoiceNotFound();
      await this.record(tx, invoice, "invoice.updated");
      return { invoice, lines: lines ?? [] };
    });
    return this.toDetail(ownerId, saved);
  }

  async delete(ownerId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await this.invoicesRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw invoiceNotFound();
      assertTransition(current.status, "delete");
      await this.activityRecorder.deleteForSubjectForOwner(tx, ownerId, "invoice", id);
      await this.invoicesRepository.deleteDraftForOwner(tx, ownerId, id);
    });
    this.logger.log(`Invoice ${id} of owner ${ownerId} deleted`);
  }

  private async record(tx: DbExecutor, invoice: InvoiceRow, action: string): Promise<void> {
    await this.activityRecorder.record(tx, {
      ownerId: invoice.ownerId,
      subjectType: "invoice",
      subjectId: invoice.id,
      action,
      actor: "owner",
    });
  }

  private async toDetail(
    ownerId: string,
    { invoice, lines }: InvoiceContent,
  ): Promise<InvoiceDetail> {
    const today = todayIn(await this.usersService.getTimezone(ownerId), this.clock.now());
    const problems =
      invoice.status === "draft"
        ? problemsOf({ lines, total: invoice.total, dueOn: invoice.dueOn, today })
        : [];
    return { invoice, lines, milestoneId: null, problems, today };
  }
}
