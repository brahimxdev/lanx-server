import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { afterKey, type KeysetCursor, keysetOrder } from "@/core/database/keyset.js";
import { ilikeEscaped, toLikePattern } from "@/core/database/like.js";
import type { InvoiceStatus } from "./domain/invoice-status.js";
import type { InvoiceSort } from "./invoices.schemas.js";
import {
  type InvoiceLineItemRow,
  type InvoiceRow,
  type NewInvoiceLineItemRow,
  type NewInvoiceRow,
  invoiceLineItems,
  invoices,
} from "./invoices.tables.js";

type DraftColumns =
  | "clientId"
  | "currency"
  | "discount"
  | "taxRateBps"
  | "subtotal"
  | "tax"
  | "total"
  | "amountDue"
  | "dueOn"
  | "notes";

export type NewInvoice = Pick<NewInvoiceRow, DraftColumns | "ownerId" | "projectId" | "number">;

export type InvoiceDraftPatch = Partial<Pick<NewInvoiceRow, DraftColumns>>;

// Sending fixes the due date and payments move the balance, so those draft columns stay writable.
export type InvoiceTransitionPatch = { status: InvoiceStatus } & Partial<
  Omit<
    NewInvoiceRow,
    | Exclude<DraftColumns, "dueOn" | "amountDue">
    | "id"
    | "ownerId"
    | "projectId"
    | "number"
    | "status"
    | "createdAt"
    | "updatedAt"
  >
>;

type ChildColumns = "id" | "ownerId" | "invoiceId" | "position" | "createdAt" | "updatedAt";
export type NewInvoiceLine = Omit<NewInvoiceLineItemRow, ChildColumns>;
export type NewCustomLine = Omit<NewInvoiceLine, "kind">;

export interface ListInvoicesOptions {
  status?: InvoiceStatus | undefined;
  clientId?: string | undefined;
  projectId?: string | undefined;
  overdueOn?: string | undefined;
  q?: string | undefined;
  sort: InvoiceSort;
  limit: number;
  after?: KeysetCursor | undefined;
}

const KEYSET_COLUMNS = { id: invoices.id };

@Injectable()
export class InvoicesRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewInvoice): Promise<InvoiceRow> {
    const [row] = await tx.insert(invoices).values(data).returning();
    if (!row) throw new Error("Insert into invoices returned no row");
    return row;
  }

  async insertLines(
    tx: DbExecutor,
    ownerId: string,
    invoiceId: string,
    lines: readonly NewInvoiceLine[],
  ): Promise<InvoiceLineItemRow[] | null> {
    if (!(await this.isOwnedBy(tx, ownerId, invoiceId))) return null;
    return this.insertLinesFrom(tx, ownerId, invoiceId, lines, 0);
  }

  async replaceCustomLines(
    tx: DbExecutor,
    ownerId: string,
    invoiceId: string,
    lines: readonly NewCustomLine[],
  ): Promise<InvoiceLineItemRow[] | null> {
    if (!(await this.isOwnedBy(tx, ownerId, invoiceId))) return null;
    const ofInvoice = and(
      eq(invoiceLineItems.ownerId, ownerId),
      eq(invoiceLineItems.invoiceId, invoiceId),
    );
    await tx.delete(invoiceLineItems).where(and(ofInvoice, eq(invoiceLineItems.kind, "custom")));
    const milestoneLines = await tx.$count(invoiceLineItems, ofInvoice);
    return this.insertLinesFrom(
      tx,
      ownerId,
      invoiceId,
      lines.map((line) => ({ ...line, kind: "custom" as const })),
      milestoneLines,
    );
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<InvoiceRow | null> {
    const [row] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  // system
  async findByIdForSystem(id: string, tx: DbExecutor = this.db): Promise<InvoiceRow | null> {
    const [row] = await tx.select().from(invoices).where(eq(invoices.id, id)).limit(1);
    return row ?? null;
  }

  // system: scoped by the token, not an owner
  async findByTokenHash(hash: string, tx: DbExecutor = this.db): Promise<InvoiceRow | null> {
    const [row] = await tx
      .select()
      .from(invoices)
      .where(eq(invoices.publicTokenHash, hash))
      .limit(1);
    return row ?? null;
  }

  // system
  async markViewed(tx: DbExecutor, id: string, viewedAt: Date): Promise<InvoiceRow | null> {
    const [row] = await tx
      .update(invoices)
      .set({ viewedAt })
      .where(and(eq(invoices.id, id), eq(invoices.status, "open"), isNull(invoices.viewedAt)))
      .returning();
    return row ?? null;
  }

  // system
  async setPdfIfAbsent(tx: DbExecutor, id: string, fileId: string): Promise<InvoiceRow | null> {
    const [row] = await tx
      .update(invoices)
      .set({ pdfFileId: fileId })
      .where(
        and(
          eq(invoices.id, id),
          inArray(invoices.status, ["open", "paid"]),
          isNull(invoices.pdfFileId),
        ),
      )
      .returning();
    return row ?? null;
  }

  // system
  async findSentWithoutPdf(
    before: Date,
    limit: number,
    tx: DbExecutor = this.db,
  ): Promise<Pick<InvoiceRow, "id">[]> {
    return tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(
          inArray(invoices.status, ["open", "paid"]),
          isNull(invoices.pdfFileId),
          lt(invoices.sentAt, before),
        ),
      )
      .orderBy(asc(invoices.sentAt))
      .limit(limit);
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForOwner(
    ownerId: string,
    options: ListInvoicesOptions,
    tx: DbExecutor = this.db,
  ): Promise<InvoiceRow[]> {
    const direction = options.sort === "createdAt" ? "asc" : "desc";

    return tx
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.ownerId, ownerId),
          options.status === undefined ? undefined : eq(invoices.status, options.status),
          options.clientId === undefined ? undefined : eq(invoices.clientId, options.clientId),
          options.projectId === undefined ? undefined : eq(invoices.projectId, options.projectId),
          options.overdueOn === undefined
            ? undefined
            : and(eq(invoices.status, "open"), lt(invoices.dueOn, options.overdueOn)),
          options.q === undefined
            ? undefined
            : ilikeEscaped(invoices.number, toLikePattern(options.q)),
          options.after === undefined
            ? undefined
            : afterKey(KEYSET_COLUMNS, direction, options.after),
        ),
      )
      .orderBy(...keysetOrder(KEYSET_COLUMNS, direction))
      .limit(options.limit + 1);
  }

  async findLinesForOwner(
    ownerId: string,
    invoiceId: string,
    tx: DbExecutor = this.db,
  ): Promise<InvoiceLineItemRow[]> {
    return tx
      .select()
      .from(invoiceLineItems)
      .where(and(eq(invoiceLineItems.ownerId, ownerId), eq(invoiceLineItems.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLineItems.position));
  }

  async lockForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<InvoiceRow | null> {
    const [row] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.ownerId, ownerId)))
      .limit(1)
      .for("update");
    return row ?? null;
  }

  async updateDraftForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    patch: InvoiceDraftPatch,
  ): Promise<InvoiceRow | null> {
    const [row] = await tx
      .update(invoices)
      .set(patch)
      .where(and(eq(invoices.id, id), eq(invoices.ownerId, ownerId), eq(invoices.status, "draft")))
      .returning();
    return row ?? null;
  }

  async transitionForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly InvoiceStatus[],
    patch: InvoiceTransitionPatch,
  ): Promise<InvoiceRow | null> {
    const [row] = await tx
      .update(invoices)
      .set(patch)
      .where(
        and(
          eq(invoices.id, id),
          eq(invoices.ownerId, ownerId),
          inArray(invoices.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }

  async deleteDraftForOwner(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    const deleted = await tx
      .delete(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.ownerId, ownerId), eq(invoices.status, "draft")))
      .returning({ id: invoices.id });
    return deleted.length > 0;
  }

  private async insertLinesFrom(
    tx: DbExecutor,
    ownerId: string,
    invoiceId: string,
    lines: readonly NewInvoiceLine[],
    firstPosition: number,
  ): Promise<InvoiceLineItemRow[]> {
    if (lines.length === 0) return [];
    return tx
      .insert(invoiceLineItems)
      .values(
        lines.map((line, index) => ({
          ...line,
          ownerId,
          invoiceId,
          position: firstPosition + index,
        })),
      )
      .returning();
  }

  private async isOwnedBy(tx: DbExecutor, ownerId: string, id: string): Promise<boolean> {
    return (await tx.$count(invoices, and(eq(invoices.id, id), eq(invoices.ownerId, ownerId)))) > 0;
  }
}
