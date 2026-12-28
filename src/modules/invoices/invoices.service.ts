import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import {
  type ActivityActor,
  type ActivityData,
  type ActivityEventRow,
  ActivityRecorder,
} from "@/core/activity/index.js";
import type { InvoiceTrigger } from "@/core/billing/index.js";
import type { Database, DbExecutor, Transaction } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import {
  decodeCursor,
  encodeCursor,
  type FieldError,
  type Page,
  toPage,
} from "@/core/http/index.js";
import { MoneyRangeError, sumMinor } from "@/core/money/index.js";
import { DocumentNumbers } from "@/core/numbering/index.js";
import { DomainEvents } from "@/core/outbox/index.js";
import { isWellFormedToken, PublicLinksService } from "@/core/public-links/index.js";
import { addDays, Clock, todayIn } from "@/core/time/index.js";
import { ClientsService } from "@/modules/clients/clients.service.js";
import { FilesService, type SignedDownload } from "@/modules/files/files.service.js";
import { ProjectsErrors } from "@/modules/projects/projects.errors.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import type { MilestoneRow, ProjectRow } from "@/modules/projects/projects.tables.js";
import { toClientSnapshot } from "@/modules/proposals/proposals.mapper.js";
import { UsersService } from "@/modules/users/users.service.js";
import { shouldAutoInvoice } from "./domain/auto-invoice.js";
import { problemsOf } from "./domain/invoice-sendability.js";
import { allowedFrom, assertTransition } from "./domain/invoice-status.js";
import { computeLines, computeTotals, type LineInput } from "./domain/invoice-totals.js";
import { isOverdue } from "./domain/overdue.js";
import { isInvoiceLinkActive } from "./domain/public-link.js";
import { InvoicesErrors } from "./invoices.errors.js";
import { invoiceDrafted, invoiceSent } from "./invoices.events.js";
import {
  type InvoiceDetail,
  type InvoiceListRow,
  type PublicInvoice,
  toDraftPatch,
  toInvoiceSenderSnapshot,
} from "./invoices.mapper.js";
import { InvoicesRepository, type NewCustomLine } from "./invoices.repository.js";
import type {
  ActivityQuery,
  CreateCustomInvoiceRequest,
  CreateInvoiceRequest,
  InvoiceLineInput,
  ListInvoicesQuery,
  UpdateInvoiceRequest,
  VoidInvoiceRequest,
} from "./invoices.schemas.js";
import type { InvoiceLineItemRow, InvoiceRow } from "./invoices.tables.js";

const invoiceNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Invoice not found." });

interface Pricing {
  lines: readonly LineInput[];
  discount: number;
  taxRateBps: number;
  milestoneAmount?: number | undefined;
  totalsPath?: string;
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
const price = ({
  lines,
  discount,
  taxRateBps,
  milestoneAmount,
  totalsPath = "taxRateBps",
}: Pricing): Priced => {
  const errors: FieldError[] = [];
  const lineAmounts = lines.flatMap(
    (line, i) => tryMoney(() => computeLines([line]), errors, `lineItems.${i}`) ?? [],
  );
  const allAmounts =
    milestoneAmount === undefined ? lineAmounts : [milestoneAmount, ...lineAmounts];
  const subtotal =
    errors.length === 0 ? tryMoney(() => sumMinor(allAmounts), errors, "lineItems") : undefined;
  if (subtotal !== undefined && discount > subtotal) {
    errors.push({ path: "discount", message: "Must not exceed the subtotal" });
  }
  const totals =
    errors.length === 0
      ? tryMoney(
          () => computeTotals({ lineAmounts: allAmounts, discount, taxRateBps }),
          errors,
          totalsPath,
        )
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

export interface ReceivedPayment {
  amount: number;
  paidAt: Date;
}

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
    private readonly projectsService: ProjectsService,
    private readonly filesService: FilesService,
    private readonly documentNumbers: DocumentNumbers,
    private readonly activityRecorder: ActivityRecorder,
    private readonly events: DomainEvents,
    private readonly publicLinks: PublicLinksService,
    private readonly clock: Clock,
  ) {}

  async create(ownerId: string, body: CreateInvoiceRequest): Promise<InvoiceDetail> {
    return body.source === "milestone"
      ? this.createFromMilestone(ownerId, body.milestoneId)
      : this.createCustom(ownerId, body);
  }

  async createFromMilestone(ownerId: string, milestoneId: string): Promise<InvoiceDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const { project, milestone } = await this.projectsService.lockMilestoneForBilling(
        tx,
        ownerId,
        milestoneId,
      );
      if (project.status === "archived") {
        throw new AppException(ProjectsErrors.PROJECT_INVALID_STATE, {
          detail: "An archived project's milestones can't be invoiced.",
        });
      }
      if (milestone.invoiceId !== null) {
        throw new AppException(ProjectsErrors.PROJECT_MILESTONE_INVOICED);
      }
      return this.insertFromMilestone(tx, project, milestone, "owner");
    });
    this.logger.log(
      `Invoice ${saved.invoice.id} created from milestone ${milestoneId} for owner ${ownerId}`,
    );
    return this.toDetail(ownerId, saved);
  }

  async draftForMilestone(
    ownerId: string,
    milestoneId: string,
    trigger: InvoiceTrigger,
  ): Promise<InvoiceRow | null> {
    const today = trigger === "on_due_date" ? await this.todayFor(ownerId) : null;
    const invoice = await this.db.transaction(async (tx) => {
      const locked = await this.lockMilestoneIfPresent(tx, ownerId, milestoneId);
      if (!locked || !shouldAutoInvoice({ ...locked, trigger, today })) return null;
      const saved = await this.insertFromMilestone(tx, locked.project, locked.milestone, "system");
      if (trigger === "on_due_date") {
        await this.events.add(tx, invoiceDrafted, {
          key: saved.invoice.id,
          payload: { invoiceId: saved.invoice.id, ownerId },
        });
      }
      return saved.invoice;
    });
    if (invoice) {
      this.logger.log(
        `Invoice ${invoice.id} drafted from milestone ${milestoneId} for owner ${ownerId}`,
      );
    }
    return invoice;
  }

  private async lockMilestoneIfPresent(tx: DbExecutor, ownerId: string, milestoneId: string) {
    try {
      return await this.projectsService.lockMilestoneForBilling(tx, ownerId, milestoneId);
    } catch (err) {
      if (err instanceof AppException && err.code === PlatformErrors.NOT_FOUND.code) return null;
      throw err;
    }
  }

  private async createCustom(
    ownerId: string,
    body: CreateCustomInvoiceRequest,
  ): Promise<InvoiceDetail> {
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
      await this.record(tx, invoice, "invoice.created", "owner");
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

  async list(ownerId: string, query: ListInvoicesQuery): Promise<Page<InvoiceListRow>> {
    const { sort, limit, cursor } = query;
    const after = cursor === undefined ? undefined : decodeCursor(cursor, sort, null);
    const today = await this.todayFor(ownerId);
    const rows = await this.invoicesRepository.listForOwner(ownerId, {
      status: query.status,
      clientId: query.clientId,
      projectId: query.projectId,
      overdueOn: query.overdue === undefined ? undefined : today,
      q: query.q,
      sort,
      limit,
      after: after === undefined ? undefined : { id: after.id },
    });
    const page = toPage(rows, limit, (last) => encodeCursor(sort, { id: last.id }));

    const names = await this.clientsService.getDisplayNamesForOwner(
      ownerId,
      page.data.map((row) => row.clientId),
    );
    return {
      data: page.data.map((row) => ({
        ...row,
        clientName: names.get(row.clientId) ?? "",
        overdue: isOverdue(row, today),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async activity(
    ownerId: string,
    id: string,
    query: ActivityQuery,
  ): Promise<Page<ActivityEventRow>> {
    const invoice = await this.invoicesRepository.findByIdForOwner(ownerId, id);
    if (!invoice) throw invoiceNotFound();
    return this.activityRecorder.listForSubjectForOwner(ownerId, "invoice", id, query);
  }

  async update(ownerId: string, id: string, body: UpdateInvoiceRequest): Promise<InvoiceDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.invoicesRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw invoiceNotFound();
      assertTransition(current.status, "edit");
      if (
        current.projectId !== null &&
        (body.clientId !== undefined || body.currency !== undefined)
      ) {
        throw new AppException(InvoicesErrors.INVOICE_TERMS_LOCKED);
      }

      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        await this.clientsService.requireActiveForOwner(ownerId, body.clientId, tx);
      }

      const storedLines = await this.invoicesRepository.findLinesForOwner(ownerId, id, tx);
      const milestoneLines = storedLines.filter(({ kind }) => kind === "milestone");
      const storedCustomLines = storedLines.filter(({ kind }) => kind === "custom");
      const { lineAmounts, totals } = price({
        milestoneAmount: milestoneLines[0]?.amount,
        lines: body.lineItems ?? storedCustomLines,
        discount: body.discount ?? current.discount,
        taxRateBps: body.taxRateBps ?? current.taxRateBps,
      });

      const customLines = body.lineItems
        ? await this.invoicesRepository.replaceCustomLines(
            tx,
            ownerId,
            id,
            toLineRows(body.lineItems, lineAmounts),
          )
        : storedCustomLines;
      const invoice = await this.invoicesRepository.updateDraftForOwner(tx, ownerId, id, {
        ...toDraftPatch(body),
        ...totals,
      });
      if (!invoice) throw invoiceNotFound();
      await this.record(tx, invoice, "invoice.updated", "owner");
      return { invoice, lines: [...milestoneLines, ...(customLines ?? [])] };
    });
    return this.toDetail(ownerId, saved);
  }

  async delete(ownerId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await this.lockWithProject(tx, ownerId, id);
      assertTransition(current.status, "delete");
      if (current.projectId !== null) await this.projectsService.unlinkInvoice(tx, ownerId, id);
      await this.activityRecorder.deleteForSubjectForOwner(tx, ownerId, "invoice", id);
      await this.invoicesRepository.deleteDraftForOwner(tx, ownerId, id);
    });
    this.logger.log(`Invoice ${id} of owner ${ownerId} deleted`);
  }

  async send(ownerId: string, id: string): Promise<InvoiceDetail> {
    const saved = await this.db.transaction(async (tx) => {
      const current = await this.invoicesRepository.lockForOwner(tx, ownerId, id);
      if (!current) throw invoiceNotFound();
      assertTransition(current.status, "send");

      const lines = await this.invoicesRepository.findLinesForOwner(ownerId, id, tx);
      const sender = await this.usersService.getSenderProfile(ownerId);
      const now = this.clock.now();
      const today = todayIn(sender.timezone, now);
      const problems = problemsOf({ lines, total: current.total, dueOn: current.dueOn, today });
      if (problems.length > 0) {
        throw new AppException(InvoicesErrors.INVOICE_NOT_SENDABLE, { extensions: { problems } });
      }

      const client = await this.clientsService.requireActiveForOwner(ownerId, current.clientId, tx);
      const dueOn =
        current.dueOn ?? addDays(today, await this.usersService.getPaymentTermsDays(ownerId, tx));
      const link = this.publicLinks.issue();
      const invoice = await this.invoicesRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("send"),
        {
          status: "open",
          clientSnapshot: toClientSnapshot(client),
          senderSnapshot: toInvoiceSenderSnapshot(sender),
          dueOn,
          publicTokenHash: link.hash,
          publicTokenCiphertext: link.ciphertext,
          sentAt: now,
        },
      );
      if (!invoice) throw invoiceNotFound();
      await this.record(tx, invoice, "invoice.sent", "owner");
      await this.events.add(tx, invoiceSent, { key: id, payload: { invoiceId: id, ownerId } });
      return { invoice, lines };
    });
    this.logger.log("Invoice sent", { ownerId, invoiceId: id });
    return this.toDetail(ownerId, saved);
  }

  async voidInvoice(ownerId: string, id: string, body: VoidInvoiceRequest): Promise<InvoiceDetail> {
    const { voided, ...saved } = await this.db.transaction(async (tx) => {
      const current = await this.lockWithProject(tx, ownerId, id);
      const lines = await this.invoicesRepository.findLinesForOwner(ownerId, id, tx);
      if (current.status === "void") return { invoice: current, lines, voided: false };
      // Before the status check, so a paid invoice answers with the reason the owner can act on.
      if (current.amountPaid > 0) throw new AppException(InvoicesErrors.INVOICE_HAS_PAYMENTS);
      assertTransition(current.status, "void");

      const now = this.clock.now();
      const invoice = await this.invoicesRepository.transitionForOwner(
        tx,
        ownerId,
        id,
        allowedFrom("void"),
        {
          status: "void",
          voidedAt: now,
          voidReason: body.reason || null,
          publicTokenRevokedAt: now,
        },
      );
      if (!invoice) throw invoiceNotFound();
      if (invoice.projectId !== null) await this.projectsService.unlinkInvoice(tx, ownerId, id);
      await this.record(tx, invoice, "invoice.voided", "owner");
      return { invoice, lines, voided: true };
    });
    if (voided) this.logger.log("Invoice voided", { ownerId, invoiceId: id });
    return this.toDetail(ownerId, saved);
  }

  // Call before inserting the payment: its foreign key takes a share lock that can deadlock with this one.
  async applyPayment(
    tx: Transaction,
    ownerId: string,
    invoiceId: string,
    { amount, paidAt }: ReceivedPayment,
  ): Promise<InvoiceRow> {
    const current = await this.invoicesRepository.lockForOwner(tx, ownerId, invoiceId);
    if (!current) throw invoiceNotFound();
    assertTransition(current.status, "record_payment");
    if (amount > current.amountDue) {
      throw new AppException(InvoicesErrors.INVOICE_AMOUNT_DUE_EXCEEDED, {
        extensions: { amountDue: current.amountDue },
      });
    }

    const settled = amount === current.amountDue;
    const invoice = await this.invoicesRepository.transitionForOwner(
      tx,
      ownerId,
      invoiceId,
      allowedFrom("record_payment"),
      {
        status: settled ? "paid" : "open",
        amountPaid: sumMinor([current.amountPaid, amount]),
        amountDue: sumMinor([current.amountDue, -amount]),
        paidAt: settled ? paidAt : null,
      },
    );
    if (!invoice) throw invoiceNotFound();
    return invoice;
  }

  async reversePayment(
    tx: Transaction,
    ownerId: string,
    invoiceId: string,
    amount: number,
  ): Promise<InvoiceRow> {
    const current = await this.invoicesRepository.lockForOwner(tx, ownerId, invoiceId);
    if (!current) throw invoiceNotFound();
    assertTransition(current.status, "remove_payment");

    const invoice = await this.invoicesRepository.transitionForOwner(
      tx,
      ownerId,
      invoiceId,
      allowedFrom("remove_payment"),
      {
        status: "open",
        amountPaid: sumMinor([current.amountPaid, -amount]),
        amountDue: sumMinor([current.amountDue, amount]),
        paidAt: null,
      },
    );
    if (!invoice) throw invoiceNotFound();
    return invoice;
  }

  async viewPublic(token: string): Promise<PublicInvoice> {
    const found = await this.requireByActiveToken(token);

    let invoice = found;
    if (found.status === "open" && found.viewedAt === null) {
      invoice = await this.db.transaction(async (tx) => {
        const viewed = await this.invoicesRepository.markViewed(tx, found.id, this.clock.now());
        if (!viewed) return found;
        await this.record(tx, viewed, "invoice.viewed", "client");
        return viewed;
      });
    }
    return {
      invoice,
      lines: await this.invoicesRepository.findLinesForOwner(invoice.ownerId, invoice.id),
      today: await this.todayFor(invoice.ownerId),
    };
  }

  async createPublicDownloadUrl(token: string): Promise<SignedDownload> {
    const invoice = await this.requireByActiveToken(token);
    if (invoice.pdfFileId === null) throw new AppException(InvoicesErrors.INVOICE_PDF_NOT_READY);
    return this.filesService.createDownloadUrl(invoice.ownerId, invoice.pdfFileId, {
      disposition: "attachment",
    });
  }

  private async requireByActiveToken(token: string): Promise<InvoiceRow> {
    if (!isWellFormedToken(token)) throw invoiceNotFound();
    const invoice = await this.invoicesRepository.findByTokenHash(
      this.publicLinks.hashToken(token),
    );
    if (!invoice) throw invoiceNotFound();
    if (!isInvoiceLinkActive(invoice)) throw new AppException(PlatformErrors.PUBLIC_LINK_INACTIVE);
    return invoice;
  }

  private async lockWithProject(tx: DbExecutor, ownerId: string, id: string): Promise<InvoiceRow> {
    const found = await this.invoicesRepository.findByIdForOwner(ownerId, id, tx);
    if (!found) throw invoiceNotFound();
    // Lock order is project, invoice, milestone; anything else can deadlock with a schedule edit.
    if (found.projectId !== null) {
      await this.projectsService.lockForBilling(tx, ownerId, found.projectId);
    }
    const current = await this.invoicesRepository.lockForOwner(tx, ownerId, id);
    if (!current) throw invoiceNotFound();
    return current;
  }

  private async insertFromMilestone(
    tx: DbExecutor,
    project: ProjectRow,
    milestone: MilestoneRow,
    actor: ActivityActor,
  ): Promise<InvoiceContent> {
    const { ownerId } = project;
    const { totals } = price({
      milestoneAmount: milestone.amount,
      lines: [],
      discount: 0,
      taxRateBps: project.taxRateBps,
      totalsPath: "milestoneId",
    });
    const number = await this.documentNumbers.next(tx, ownerId, "invoice");
    const invoice = await this.invoicesRepository.insert(tx, {
      ownerId,
      number,
      clientId: project.clientId,
      projectId: project.id,
      currency: project.currency,
      discount: 0,
      taxRateBps: project.taxRateBps,
      dueOn: null,
      notes: null,
      ...totals,
    });
    const lines = await this.invoicesRepository.insertLines(tx, ownerId, invoice.id, [
      {
        kind: "milestone",
        description: milestone.title,
        quantity: "1.000",
        unitAmount: milestone.amount,
        amount: milestone.amount,
      },
    ]);
    await this.projectsService.linkInvoice(tx, ownerId, milestone.id, invoice.id);
    await this.record(tx, invoice, "invoice.created", actor, { milestoneId: milestone.id });
    return { invoice, lines: lines ?? [] };
  }

  private async record(
    tx: DbExecutor,
    invoice: InvoiceRow,
    action: string,
    actor: ActivityActor,
    data?: ActivityData,
  ): Promise<void> {
    await this.activityRecorder.record(tx, {
      ownerId: invoice.ownerId,
      subjectType: "invoice",
      subjectId: invoice.id,
      action,
      actor,
      data,
    });
  }

  private async todayFor(ownerId: string): Promise<string> {
    return todayIn(await this.usersService.getTimezone(ownerId), this.clock.now());
  }

  private async toDetail(
    ownerId: string,
    { invoice, lines }: InvoiceContent,
  ): Promise<InvoiceDetail> {
    const today = await this.todayFor(ownerId);
    const problems =
      invoice.status === "draft"
        ? problemsOf({ lines, total: invoice.total, dueOn: invoice.dueOn, today })
        : [];
    const milestoneIds =
      invoice.projectId === null
        ? undefined
        : await this.projectsService.getMilestoneIdsByInvoice(ownerId, [invoice.id]);
    return {
      invoice,
      lines,
      milestoneId: milestoneIds?.get(invoice.id) ?? null,
      problems,
      publicUrl: this.publicUrlOf(invoice),
      today,
    };
  }

  private publicUrlOf(invoice: InvoiceRow): string | null {
    if (!isInvoiceLinkActive(invoice) || invoice.publicTokenCiphertext === null) return null;
    const token = this.publicLinks.reveal(invoice.publicTokenCiphertext);
    if (token === null) {
      this.logger.error("Public link could not be revealed", { invoiceId: invoice.id });
      return null;
    }
    return this.publicLinks.urlFor("invoices", token);
  }
}
