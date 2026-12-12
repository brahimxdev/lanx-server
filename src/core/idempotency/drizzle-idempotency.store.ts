import { createHash } from "node:crypto";
import { Injectable, Optional } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type {
  IdempotencyAcquireResult,
  IdempotencyStore,
  IdempotencyStoredPayload,
} from "@nestjs/idempotency";
import { IdempotencyStorage } from "@nestjs/idempotency";
import { and, eq, gt, inArray, lte } from "drizzle-orm";
import type { Database } from "@/core/database/database.types.js";
import { Clock } from "@/core/time/index.js";
import { idempotencyKeys } from "./idempotency.tables.js";

const MAX_ACQUIRE_ROUNDS = 5;

const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

@Injectable()
export class DrizzleIdempotencyStore implements IdempotencyStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clock: Clock,
    @Optional() storage?: IdempotencyStorage,
  ) {
    storage?.registerSource(this);
  }

  async acquire(
    key: string,
    owner: string,
    fingerprint: string,
    lockTtl: number,
  ): Promise<IdempotencyAcquireResult> {
    const keyHash = hashKey(key);

    for (let round = 0; round < MAX_ACQUIRE_ROUNDS; round++) {
      const now = this.now();
      const lock = { key, fingerprint, owner, response: null, expiresAt: now + lockTtl };

      // Inserts a free key, or takes over an expired one; returns a row only to the winner.
      const won = await this.db
        .insert(idempotencyKeys)
        .values({ keyHash, ...lock })
        .onConflictDoUpdate({
          target: idempotencyKeys.keyHash,
          set: lock,
          setWhere: lte(idempotencyKeys.expiresAt, now),
        })
        .returning({ keyHash: idempotencyKeys.keyHash });
      if (won.length > 0) return { state: "acquired" };

      const [existing] = await this.db
        .select()
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.keyHash, keyHash), gt(idempotencyKeys.expiresAt, now)));
      if (!existing) continue;

      if (existing.response !== null && existing.owner === null) {
        return {
          state: "completed",
          fingerprint: existing.fingerprint,
          response: existing.response,
        };
      }
      return { state: "in-flight", fingerprint: existing.fingerprint };
    }

    throw new Error(`Idempotency acquire did not settle after ${MAX_ACQUIRE_ROUNDS} rounds`);
  }

  async complete(
    key: string,
    owner: string,
    response: IdempotencyStoredPayload,
    ttl: number,
  ): Promise<boolean> {
    const now = this.now();
    const rows = await this.db
      .update(idempotencyKeys)
      .set({ owner: null, response, expiresAt: now + ttl })
      .where(this.liveLock(key, owner, now))
      .returning({ keyHash: idempotencyKeys.keyHash });
    return rows.length > 0;
  }

  async release(key: string, owner: string): Promise<boolean> {
    const rows = await this.db
      .delete(idempotencyKeys)
      .where(this.liveLock(key, owner, this.now()))
      .returning({ keyHash: idempotencyKeys.keyHash });
    return rows.length > 0;
  }

  async extend(key: string, owner: string, lockTtl: number): Promise<boolean> {
    const now = this.now();
    const rows = await this.db
      .update(idempotencyKeys)
      .set({ expiresAt: now + lockTtl })
      .where(this.liveLock(key, owner, now))
      .returning({ keyHash: idempotencyKeys.keyHash });
    return rows.length > 0;
  }

  /** Deletes up to `limit` expired locks and records; returns how many. */
  // system
  async prune(limit = 1000): Promise<number> {
    const now = this.now();
    const expired = this.db
      .select({ keyHash: idempotencyKeys.keyHash })
      .from(idempotencyKeys)
      .where(lte(idempotencyKeys.expiresAt, now))
      .limit(limit);
    const rows = await this.db
      .delete(idempotencyKeys)
      .where(and(inArray(idempotencyKeys.keyHash, expired), lte(idempotencyKeys.expiresAt, now)))
      .returning({ keyHash: idempotencyKeys.keyHash });
    return rows.length;
  }

  private liveLock(key: string, owner: string, now: number) {
    return and(
      eq(idempotencyKeys.keyHash, hashKey(key)),
      eq(idempotencyKeys.owner, owner),
      gt(idempotencyKeys.expiresAt, now),
    );
  }

  private now(): number {
    return this.clock.now().getTime();
  }
}
