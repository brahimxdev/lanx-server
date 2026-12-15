import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { and, eq, getColumns, inArray, or, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import {
  type KeysetColumns,
  type KeysetCursor,
  type KeysetDirection,
  afterKey,
  keysetOrder,
} from "@/core/database/keyset.js";
import { ilikeEscaped, toLikePattern } from "@/core/database/like.js";
import type { ClientSort } from "./clients.schemas.js";
import { type ClientRow, clients, type NewClientRow } from "./clients.tables.js";
import type { ClientStatus } from "./domain/client-status.js";

export type NewClient = Omit<
  NewClientRow,
  "id" | "status" | "archivedAt" | "createdAt" | "updatedAt"
>;

// status and archivedAt are left out so a PATCH can't undo an archive (TRD §9 row 5).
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
  after?: KeysetCursor | undefined;
}

export type ClientListRow = ClientRow & { sortKey: string };

// Same expression as clients_owner_display_name_idx, so the index serves the sort.
const lowerName = sql<string>`lower(${clients.displayName})`;

const SORTS: Record<ClientSort, { columns: KeysetColumns; direction: KeysetDirection }> = {
  name: { columns: { key: lowerName, id: clients.id }, direction: "asc" },
  "-name": { columns: { key: lowerName, id: clients.id }, direction: "desc" },
  createdAt: { columns: { id: clients.id }, direction: "asc" },
  "-createdAt": { columns: { id: clients.id }, direction: "desc" },
};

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

  // Returns null when nothing matched, so the caller can reload the row.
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

  async findDisplayNamesForOwner(
    ownerId: string,
    ids: readonly string[],
    tx: DbExecutor = this.db,
  ): Promise<{ id: string; displayName: string }[]> {
    if (ids.length === 0) return [];
    return tx
      .select({ id: clients.id, displayName: clients.displayName })
      .from(clients)
      .where(and(eq(clients.ownerId, ownerId), inArray(clients.id, [...ids])));
  }

  // Fetches limit + 1. The owner filter always applies, so a forged cursor only moves within these rows.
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
