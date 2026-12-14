import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq, inArray } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { type ClientRow, clients, type NewClientRow } from "./clients.tables.js";
import type { ClientStatus } from "./domain/client-status.js";

/** Input for `insert`: a new client always starts `active`, unarchived. */
export type NewClient = Omit<
  NewClientRow,
  "id" | "status" | "archivedAt" | "createdAt" | "updatedAt"
>;

/**
 * The columns a partial update may change. `status` and `archivedAt` are left out on purpose:
 * only `updateStatusForOwner` moves them, so a PATCH can't undo an archive (TRD §9 row 5).
 */
export type ClientPatch = Partial<
  Omit<NewClientRow, "id" | "ownerId" | "status" | "archivedAt" | "createdAt" | "updatedAt">
>;

export interface ClientStatusPatch {
  status: ClientStatus;
  archivedAt: Date | null;
}

@Injectable()
export class ClientsRepository {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async insert(tx: DbExecutor, data: NewClient): Promise<ClientRow> {
    const [row] = await tx.insert(clients).values(data).returning();
    if (!row) throw new Error("Insert into clients returned no row");
    return row;
  }

  async findByIdForOwner(
    ownerId: string,
    id: string,
    tx: DbExecutor = this.db,
  ): Promise<ClientRow | null> {
    const [row] = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.id, id), eq(clients.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  /** Returns `null` when the client doesn't exist or belongs to another owner. */
  async updateForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    patch: ClientPatch,
  ): Promise<ClientRow | null> {
    const [row] = await tx
      .update(clients)
      .set(patch)
      .where(and(eq(clients.id, id), eq(clients.ownerId, ownerId)))
      .returning();
    return row ?? null;
  }

  /**
   * Moves the client to `patch.status` if its status is in `from`. Returns `null` when nothing
   * matched (wrong status, another owner's, or unknown), so the caller can reload the row.
   */
  async updateStatusForOwner(
    tx: DbExecutor,
    ownerId: string,
    id: string,
    from: readonly ClientStatus[],
    patch: ClientStatusPatch,
  ): Promise<ClientRow | null> {
    const [row] = await tx
      .update(clients)
      .set(patch)
      .where(
        and(eq(clients.id, id), eq(clients.ownerId, ownerId), inArray(clients.status, [...from])),
      )
      .returning();
    return row ?? null;
  }
}
