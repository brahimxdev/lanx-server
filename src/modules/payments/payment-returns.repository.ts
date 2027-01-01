import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, asc, eq, inArray, lte, notInArray, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { isFinal, REFUND_STATUSES } from "./domain/refund-status.js";
import {
  type NewPaymentDisputeRow,
  type NewPaymentRefundRow,
  type PaymentDisputeRow,
  paymentDisputes,
  type PaymentRefundRow,
  paymentRefunds,
} from "./payments.tables.js";

export type NewPaymentRefund = Omit<NewPaymentRefundRow, "id" | "createdAt" | "updatedAt">;
export type NewPaymentDispute = Omit<NewPaymentDisputeRow, "id" | "createdAt" | "updatedAt">;

const FINAL_REFUND_STATUSES = REFUND_STATUSES.filter(isFinal);

@Injectable()
export class PaymentReturnsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // Null when the stored refund is already final.
  async upsertRefund(tx: DbExecutor, data: NewPaymentRefund): Promise<PaymentRefundRow | null> {
    const [row] = await tx
      .insert(paymentRefunds)
      .values(data)
      .onConflictDoUpdate({
        target: paymentRefunds.providerRefundId,
        set: {
          status: sql`excluded.status`,
          amount: sql`excluded.amount`,
          completedAt: sql`excluded.completed_at`,
          updatedAt: sql`now()`,
        },
        setWhere: and(
          eq(paymentRefunds.ownerId, data.ownerId),
          eq(paymentRefunds.paymentId, data.paymentId),
          notInArray(paymentRefunds.status, FINAL_REFUND_STATUSES),
        )!,
      })
      .returning();
    return row ?? null;
  }

  // Null when the stored dispute is newer.
  async upsertDispute(tx: DbExecutor, data: NewPaymentDispute): Promise<PaymentDisputeRow | null> {
    const [row] = await tx
      .insert(paymentDisputes)
      .values(data)
      .onConflictDoUpdate({
        target: paymentDisputes.providerDisputeId,
        set: {
          status: sql`excluded.status`,
          amount: sql`excluded.amount`,
          reason: sql`excluded.reason`,
          responseDeadlineAt: sql`excluded.response_deadline_at`,
          providerUpdatedAt: sql`excluded.provider_updated_at`,
          updatedAt: sql`now()`,
        },
        setWhere: and(
          eq(paymentDisputes.ownerId, data.ownerId),
          eq(paymentDisputes.paymentId, data.paymentId),
          lte(paymentDisputes.providerUpdatedAt, sql`excluded.provider_updated_at`),
        )!,
      })
      .returning();
    return row ?? null;
  }

  async listRefundsForOwner(
    ownerId: string,
    paymentIds: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<PaymentRefundRow[]> {
    if (paymentIds.length === 0) return [];
    return tx
      .select()
      .from(paymentRefunds)
      .where(
        and(
          eq(paymentRefunds.ownerId, ownerId),
          inArray(paymentRefunds.paymentId, [...paymentIds]),
        ),
      )
      .orderBy(asc(paymentRefunds.id));
  }

  async listDisputesForOwner(
    ownerId: string,
    paymentIds: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<PaymentDisputeRow[]> {
    if (paymentIds.length === 0) return [];
    return tx
      .select()
      .from(paymentDisputes)
      .where(
        and(
          eq(paymentDisputes.ownerId, ownerId),
          inArray(paymentDisputes.paymentId, [...paymentIds]),
        ),
      )
      .orderBy(asc(paymentDisputes.id));
  }
}
