import { Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { z } from "zod";
import type { Database, DbExecutor } from "@/core/database/database.types.js";
import { isCheckViolation } from "@/core/database/errors/pg-errors.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { decodeCursor, encodeCursor, type Page, toPage } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import { toClientPatch } from "./clients.mapper.js";
import { type ClientListRow, ClientsRepository } from "./clients.repository.js";
import {
  CLIENT_NAME_REQUIRED,
  type ClientSort,
  type CreateClientRequest,
  type ListClientsQuery,
  type UpdateClientRequest,
} from "./clients.schemas.js";
import type { ClientRow } from "./clients.tables.js";
import { ClientsErrors } from "./clients.errors.js";
import { allowedFrom, type ClientAction, targetOf } from "./domain/client-status.js";

const clientNotFound = () =>
  new AppException(PlatformErrors.NOT_FOUND, { detail: "Client not found." });

/** Set by the database: the update would leave neither `company_name` nor `first_name`. */
const NAME_REQUIRED_CONSTRAINT = "clients_name_required_check";

/** The same `422` the create schema gives when both are missing. */
const nameRequired = () =>
  new AppException(PlatformErrors.VALIDATION_FAILED, {
    extensions: { errors: [{ path: "companyName", message: CLIENT_NAME_REQUIRED }] },
  });

/** The `name` sorts carry `lower(display_name)` in the cursor; the `createdAt` sorts carry the id alone. */
const isKeyedSort = (sort: ClientSort): boolean => sort === "name" || sort === "-name";

/** Create, read, update (03-03), list (03-04), archive, restore and the consumer API (03-05). */
@Injectable()
export class ClientsService {
  private readonly logger = new Logger(ClientsService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clientsRepository: ClientsRepository,
    private readonly clock: Clock,
  ) {}

  async create(ownerId: string, body: CreateClientRequest): Promise<ClientRow> {
    return this.db.transaction((tx) =>
      this.clientsRepository.insert(tx, { ...toClientPatch(body), email: body.email, ownerId }),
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
   * The client, if it is `active`: the check another module makes on a request's `clientId`
   * before **creating** a document (TRD §15). Pass your `tx`. `404 NOT_FOUND` when it doesn't
   * exist or belongs to another owner, `409 CLIENT_ARCHIVED` when it's archived. No row lock: an
   * archive in the same instant is accepted.
   */
  async requireActiveForOwner(ownerId: string, id: string, tx?: DbExecutor): Promise<ClientRow> {
    const client = await this.getForOwner(ownerId, id, tx);
    if (client.status === "archived") throw new AppException(ClientsErrors.CLIENT_ARCHIVED);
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

  /**
   * Partial update, in either status. Never touches `status` or `archivedAt` (§9 row 5). Leaving
   * the client without `companyName` and `firstName` is a `422`: the database's name check decides,
   * against the row as it is, so a concurrent update can't slip past it.
   */
  async update(ownerId: string, id: string, body: UpdateClientRequest): Promise<ClientRow> {
    const client = await this.db
      .transaction((tx) =>
        this.clientsRepository.updateForOwner(tx, ownerId, id, toClientPatch(body)),
      )
      .catch((err: unknown) => {
        throw isCheckViolation(err, NAME_REQUIRED_CONSTRAINT) ? nameRequired() : err;
      });
    if (!client) throw clientNotFound();
    return client;
  }

  /** `active` → `archived`. Archiving an archived client returns it unchanged (§5, §9 row 11). */
  async archive(ownerId: string, id: string): Promise<ClientRow> {
    return this.transition(ownerId, id, "archive");
  }

  /** `archived` → `active`. Restoring an active client returns it unchanged (§5, §9 row 11). */
  async restore(ownerId: string, id: string): Promise<ClientRow> {
    return this.transition(ownerId, id, "restore");
  }

  /**
   * The conditional update is the concurrency guard (§9 rows 3 and 4): when it matches nothing,
   * the client is already in the target status (a repeat, or a concurrent request that won), so
   * the reloaded row is the answer. Only a missing row is an error.
   */
  private async transition(ownerId: string, id: string, action: ClientAction): Promise<ClientRow> {
    return this.db.transaction(async (tx) => {
      const status = targetOf(action);
      const moved = await this.clientsRepository.updateStatusForOwner(
        tx,
        ownerId,
        id,
        allowedFrom(action),
        { status, archivedAt: status === "archived" ? this.clock.now() : null },
      );
      if (moved) {
        this.logger.log(`Client ${id} of owner ${ownerId} ${status}`);
        return moved;
      }
      return this.getForOwner(ownerId, id, tx);
    });
  }
}
