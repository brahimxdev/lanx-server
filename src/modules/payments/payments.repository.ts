import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { afterKey, type KeysetCursor, keysetOrder } from "@/core/database/keyset.js";
import { type NewPaymentRow, type PaymentRow, payments } from "./payments.tables.js";

export type NewPayment = Omit<NewPaymentRow, "id" | "createdAt" | "updatedAt">;

export interface ListPaymentsOptions {
  limit: number;
  after?: KeysetCursor | undefined;
}

const KEYSET_COLUMNS = { id: payments.id };

@Injectable()
export class PaymentsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewPayment): Promise<PaymentRow> {
    const [row] = await tx.insert(payments).values(data).returning();
    if (!row) throw new Error("Insert into payments returned no row");
    return row;
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
  async listForOwner(
    ownerId: string,
    invoiceId: string,
    { limit, after }: ListPaymentsOptions,
    tx: DbExecutor = this.db,
  ): Promise<PaymentRow[]> {
    return tx
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.ownerId, ownerId),
          eq(payments.invoiceId, invoiceId),
          after === undefined ? undefined : afterKey(KEYSET_COLUMNS, "desc", after),
        ),
      )
      .orderBy(...keysetOrder(KEYSET_COLUMNS, "desc"))
      .limit(limit + 1);
  }

  async deleteForOwner(
    tx: DbExecutor,
    ownerId: string,
    invoiceId: string,
    id: string,
  ): Promise<PaymentRow | null> {
    const [row] = await tx
      .delete(payments)
      .where(
        and(eq(payments.id, id), eq(payments.ownerId, ownerId), eq(payments.invoiceId, invoiceId)),
      )
      .returning();
    return row ?? null;
  }
}
