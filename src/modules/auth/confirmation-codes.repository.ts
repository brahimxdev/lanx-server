import type { EmailTokenPurpose } from "@nestjs/authentication";
import { Injectable } from "@nestjs/common";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/core/database/database.types.js";
import { type AuthCodeRow, authCodes } from "./auth.tables.js";

export interface NewAuthCode {
  userId: string;
  purpose: EmailTokenPurpose;
  codeHash: string;
  tokenCiphertext: string;
  createdAt: Date;
  expiresAt: Date;
}

@Injectable()
export class ConfirmationCodesRepository {
  async replace(tx: DbExecutor, code: NewAuthCode): Promise<void> {
    await tx
      .insert(authCodes)
      .values(code)
      .onConflictDoUpdate({
        target: [authCodes.userId, authCodes.purpose],
        set: {
          codeHash: code.codeHash,
          tokenCiphertext: code.tokenCiphertext,
          createdAt: code.createdAt,
          expiresAt: code.expiresAt,
          attempts: 0,
        },
      });
  }

  // Counts the guess before it is checked, so parallel guesses can't exceed the cap.
  async attempt(
    tx: DbExecutor,
    userId: string,
    purpose: EmailTokenPurpose,
    now: Date,
    maxAttempts: number,
  ): Promise<AuthCodeRow | null> {
    const [row] = await tx
      .update(authCodes)
      .set({ attempts: sql`${authCodes.attempts} + 1` })
      .where(
        and(
          eq(authCodes.userId, userId),
          eq(authCodes.purpose, purpose),
          gt(authCodes.expiresAt, now),
          lt(authCodes.attempts, maxAttempts),
        ),
      )
      .returning();
    return row ?? null;
  }

  async consume(tx: DbExecutor, id: string): Promise<string | null> {
    const [row] = await tx
      .delete(authCodes)
      .where(eq(authCodes.id, id))
      .returning({ tokenCiphertext: authCodes.tokenCiphertext });
    return row?.tokenCiphertext ?? null;
  }
}
