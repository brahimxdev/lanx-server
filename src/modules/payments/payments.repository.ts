import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { afterKey, type KeysetCursor, keysetOrder } from "@/core/database/keyset.js";
import { MoneyRangeError } from "@/core/money/index.js";
import { type NewPaymentRow, type PaymentRow, payments } from "./payments.tables.js";

export type NewPayment = Omit<NewPaymentRow, "id" | "createdAt" | "updatedAt">;

export type NewBachsPayment = Pick<
  PaymentRow,
  "ownerId" | "invoiceId" | "method" | "amount" | "currency" | "paidAt"
> & { providerChargeId: string; checkoutId: string; providerUpdatedAt: Date };

export interface ReceivedTotal {
  received: number;
  paidAt: Date | null;
}

export interface ListPaymentsOptions {
  limit: number;
  after?: KeysetCursor | undefined;
}

const KEYSET_COLUMNS = { id: payments.id };

const moneyLeft = sql`${payments.amount} - ${payments.refundedAmount} - ${payments.lostAmount}`;

// Postgres sums bigint into numeric, which arrives as a string.
const toSafeAmount = (value: string): number => {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new MoneyRangeError("Sum exceeds the safe range");
  return amount;
};

@Injectable()
export class PaymentsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewPayment): Promise<PaymentRow> {
    const [row] = await tx.insert(payments).values(data).returning();
    if (!row) throw new Error("Insert into payments returned no row");
    return row;
  }

  // Null when the stored row is newer.
  async upsertByCharge(tx: DbExecutor, data: NewBachsPayment): Promise<PaymentRow | null> {
    const [row] = await tx
      .insert(payments)
      .values({ ...data, provider: "bachs" })
      .onConflictDoUpdate({
        target: payments.providerChargeId,
        targetWhere: isNotNull(payments.providerChargeId),
        set: {
          amount: sql`excluded.amount`,
          method: sql`excluded.method`,
          paidAt: sql`excluded.paid_at`,
          providerUpdatedAt: sql`excluded.provider_updated_at`,
          updatedAt: sql`now()`,
        },
        setWhere: and(
          eq(payments.ownerId, data.ownerId),
          eq(payments.invoiceId, data.invoiceId),
          lte(payments.providerUpdatedAt, sql`excluded.provider_updated_at`),
        )!,
      })
      .returning();
    return row ?? null;
  }

  async sumReceivedForOwner(
    tx: DbExecutor,
    ownerId: string,
    invoiceId: string,
  ): Promise<ReceivedTotal> {
    const [row] = await tx
      .select({
        received: sql<string>`coalesce(sum(${moneyLeft}), 0)::text`,
        paidAt: sql<Date | null>`max(${payments.paidAt}) filter (where ${moneyLeft} > 0)`.mapWith(
          payments.paidAt,
        ),
      })
      .from(payments)
      .where(and(eq(payments.ownerId, ownerId), eq(payments.invoiceId, invoiceId)));
    if (!row) throw new Error("Sum of payments returned no row");
    return { received: toSafeAmount(row.received), paidAt: row.paidAt };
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
