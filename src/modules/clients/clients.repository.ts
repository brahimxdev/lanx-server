import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type SQL, and, eq, getColumns, inArray, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import {
  type KeysetColumns,
  type KeysetCursor,
  type KeysetDirection,
  afterKey,
  keysetOrder,
} from "@/core/database/keyset.js";
import type { ClientSort } from "./clients.schemas.js";
import { type ClientRow, clients, type NewClientRow } from "./clients.tables.js";
import type { ClientStatus } from "./domain/client-status.js";
import { toLikePattern } from "./domain/search.js";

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

export interface ListClientsOptions {
  status: ClientStatus | "all";
  q?: string | undefined;
  sort: ClientSort;
  limit: number;
  /** The decoded cursor: rows strictly after it in the sort order. */
  after?: KeysetCursor | undefined;
}

/** A listed client with `sortKey`, Postgres' `lower(display_name)`, for the `name` sorts' cursor. */
export type ClientListRow = ClientRow & { sortKey: string };

/**
 * `lower(display_name)`: the same expression as `clients_owner_display_name_idx`, so the index
 * serves the sort.
 */
const lowerName = sql<string>`lower(${clients.displayName})`;

const SORTS: Record<ClientSort, { columns: KeysetColumns; direction: KeysetDirection }> = {
  name: { columns: { key: lowerName, id: clients.id }, direction: "asc" },
  "-name": { columns: { key: lowerName, id: clients.id }, direction: "desc" },
  createdAt: { columns: { id: clients.id }, direction: "asc" },
  "-createdAt": { columns: { id: clients.id }, direction: "desc" },
};

/** `ILIKE` with the escape character spelled out: Drizzle's `ilike()` leaves `ESCAPE` off. */
const ilikeEscaped = (column: AnyPgColumn, pattern: string): SQL =>
  sql`${column} ILIKE ${pattern} ESCAPE '\\'`;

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

  /**
   * Up to `limit + 1` of the owner's clients in `sort` order, after `options.after`. The owner
   * filter always applies, so a cursor carrying another owner's id only moves within these rows.
   */
  async listForOwner(
    ownerId: string,
    options: ListClientsOptions,
    tx: DbExecutor = this.db,
  ): Promise<ClientListRow[]> {
    const { columns, direction } = SORTS[options.sort];
    const pattern = options.q === undefined ? undefined : toLikePattern(options.q);

    return tx
      .select({ ...getColumns(clients), sortKey: lowerName })
      .from(clients)
      .where(
        and(
          eq(clients.ownerId, ownerId),
          options.status === "all" ? undefined : eq(clients.status, options.status),
          pattern === undefined
            ? undefined
            : or(
                ilikeEscaped(clients.companyName, pattern),
                ilikeEscaped(clients.firstName, pattern),
                ilikeEscaped(clients.lastName, pattern),
                ilikeEscaped(clients.displayName, pattern),
                ilikeEscaped(clients.email, pattern),
              ),
          options.after === undefined ? undefined : afterKey(columns, direction, options.after),
        ),
      )
      .orderBy(...keysetOrder(columns, direction))
      .limit(options.limit + 1);
  }
}
