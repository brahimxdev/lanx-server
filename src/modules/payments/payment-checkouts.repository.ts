import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import type { CheckoutStatus } from "./domain/checkout-status.js";
import {
  type NewPaymentCheckoutRow,
  type PaymentCheckoutRow,
  paymentCheckouts,
} from "./payments.tables.js";

export type NewPaymentCheckout = Omit<NewPaymentCheckoutRow, "id" | "createdAt">;

export type CheckoutStatusPatch = { status: CheckoutStatus } & Partial<
  Pick<NewPaymentCheckoutRow, "providerCheckoutId" | "url" | "expiresAt" | "nextCheckAt">
>;

@Injectable()
export class PaymentCheckoutsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewPaymentCheckout): Promise<PaymentCheckoutRow> {
    const [row] = await tx.insert(paymentCheckouts).values(data).returning();
    if (!row) throw new Error("Insert into payment_checkouts returned no row");
    return row;
  }

  /** Restarts the window in which one request may create the session. */
  async claimForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    now: Date,
  ): Promise<PaymentCheckoutRow | null> {
    const [row] = await tx
      .update(paymentCheckouts)
      .set({ updatedAt: now })
      .where(
        and(
          eq(paymentCheckouts.id, id),
          eq(paymentCheckouts.ownerId, ownerId),
          eq(paymentCheckouts.status, "creating"),
        ),
      )
      .returning();
    return row ?? null;
  }

  // Null when the checkout isn't in one of `from`.
  async updateStatusForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly CheckoutStatus[],
    patch: CheckoutStatusPatch,
  ): Promise<PaymentCheckoutRow | null> {
    const [row] = await tx
      .update(paymentCheckouts)
      .set(patch)
      .where(
        and(
          eq(paymentCheckouts.id, id),
          eq(paymentCheckouts.ownerId, ownerId),
          inArray(paymentCheckouts.status, [...from]),
        ),
      )
      .returning();
    return row ?? null;
  }

  async findLatestForOwner(
    ownerId: string,
    invoiceId: string,
    tx: DbExecutor = this.db,
  ): Promise<PaymentCheckoutRow | null> {
    const [row] = await tx
      .select()
      .from(paymentCheckouts)
      .where(and(eq(paymentCheckouts.ownerId, ownerId), eq(paymentCheckouts.invoiceId, invoiceId)))
      .orderBy(desc(paymentCheckouts.attempt))
      .limit(1);
    return row ?? null;
  }

  // system
  async findByProviderCheckoutId(
    providerCheckoutId: string,
    tx: DbExecutor = this.db,
  ): Promise<PaymentCheckoutRow | null> {
    const [row] = await tx
      .select()
      .from(paymentCheckouts)
      .where(eq(paymentCheckouts.providerCheckoutId, providerCheckoutId))
      .limit(1);
    return row ?? null;
  }

  // system
  async findByReference(
    reference: string,
    tx: DbExecutor = this.db,
  ): Promise<PaymentCheckoutRow | null> {
    const [row] = await tx
      .select()
      .from(paymentCheckouts)
      .where(eq(paymentCheckouts.reference, reference))
      .limit(1);
    return row ?? null;
  }
}
