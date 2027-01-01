import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq, isNull } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import {
  type NewPaymentAccountRow,
  type PaymentAccountRow,
  paymentAccounts,
} from "./payments.tables.js";

export type NewPaymentAccount = Pick<NewPaymentAccountRow, "ownerId" | "country" | "entityType">;

@Injectable()
export class PaymentAccountsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  // Null when the owner already has an account.
  async insert(tx: DbExecutor, data: NewPaymentAccount): Promise<PaymentAccountRow | null> {
    const [row] = await tx
      .insert(paymentAccounts)
      .values(data)
      .onConflictDoNothing({ target: paymentAccounts.ownerId })
      .returning();
    return row ?? null;
  }

  // Null when it is already set: of two concurrent onboardings, one wins.
  async setProviderAccountIdForOwner(
    tx: DbExecutor,
    ownerId: string,
    providerAccountId: string,
  ): Promise<PaymentAccountRow | null> {
    const [row] = await tx
      .update(paymentAccounts)
      .set({ providerAccountId })
      .where(and(eq(paymentAccounts.ownerId, ownerId), isNull(paymentAccounts.providerAccountId)))
      .returning();
    return row ?? null;
  }

  async findForOwner(ownerId: string, tx: DbExecutor = this.db): Promise<PaymentAccountRow | null> {
    const [row] = await tx
      .select()
      .from(paymentAccounts)
      .where(eq(paymentAccounts.ownerId, ownerId))
      .limit(1);
    return row ?? null;
  }

  // system
  async findByProviderAccountId(
    providerAccountId: string,
    tx: DbExecutor = this.db,
  ): Promise<PaymentAccountRow | null> {
    const [row] = await tx
      .select()
      .from(paymentAccounts)
      .where(eq(paymentAccounts.providerAccountId, providerAccountId))
      .limit(1);
    return row ?? null;
  }
}
