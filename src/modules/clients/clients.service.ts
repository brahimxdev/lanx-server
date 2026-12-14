import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { z } from "zod";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { decodeCursor, encodeCursor, type Page, toPage } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import { toClientPatch } from "./clients.mapper.js";
import { type ClientListRow, ClientsRepository } from "./clients.repository.js";
import type {
  ClientSort,
  CreateClientRequest,
  ListClientsQuery,
  UpdateClientRequest,
} from "./clients.schemas.js";
import type { ClientRow } from "./clients.tables.js";

const clientNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Client not found." });

/** The `name` sorts carry `lower(name)` in the cursor; the `createdAt` sorts carry the id alone. */
const isKeyedSort = (sort: ClientSort): boolean => sort === "name" || sort === "-name";

/** Create, read, update (03-03), list (03-04), archive, restore and the consumer API (03-05). */
@Injectable()
export class ClientsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clientsRepository: ClientsRepository,
    // `protected` until 03-05 reads it: `noUnusedLocals` rejects unread private fields.
    protected readonly clock: Clock,
  ) {}

  async create(ownerId: string, body: CreateClientRequest): Promise<ClientRow> {
    return this.db.transaction((tx) =>
      this.clientsRepository.insert(tx, { ...toClientPatch(body), name: body.name, ownerId }),
    );
  }

  /**
   * The client, in either status. `404 NOT_FOUND` when it doesn't exist or belongs to another
   * owner. Also the consumer API for existing documents (TRD §15): pass your `tx`.
   */
  async getForOwner(ownerId: string, id: string, tx?: DbExecutor): Promise<ClientRow> {
    const client = await this.clientsRepository.findByIdForOwner(ownerId, id, tx);
    if (!client) throw clientNotFound();
    return client;
  }

  /**
   * One page of the owner's clients (TRD §6). A cursor that doesn't decode, or was made for
   * another `sort`, is `400 INVALID_CURSOR`.
   */
  async list(ownerId: string, query: ListClientsQuery): Promise<Page<ClientListRow>> {
    const { sort, limit, cursor } = query;
    const keyed = isKeyedSort(sort);
    const after =
      cursor === undefined ? undefined : decodeCursor(cursor, sort, keyed ? z.string() : null);

    const rows = await this.clientsRepository.listForOwner(ownerId, {
      status: query.status,
      q: query.q,
      sort,
      limit,
      after,
    });

    return toPage(rows, limit, (last) =>
      encodeCursor(sort, { key: keyed ? last.sortKey : undefined, id: last.id }),
    );
  }

  /** Partial update, in either status. Never touches `status` or `archivedAt` (§9 row 5). */
  async update(ownerId: string, id: string, body: UpdateClientRequest): Promise<ClientRow> {
    const client = await this.db.transaction((tx) =>
      this.clientsRepository.updateForOwner(tx, ownerId, id, toClientPatch(body)),
    );
    if (!client) throw clientNotFound();
    return client;
  }
}
