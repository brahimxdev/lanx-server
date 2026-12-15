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

const NAME_REQUIRED_CONSTRAINT = "clients_name_required_check";

const nameRequired = () =>
  new AppException(PlatformErrors.VALIDATION_FAILED, {
    extensions: { errors: [{ path: "companyName", message: CLIENT_NAME_REQUIRED }] },
  });

const isKeyedSort = (sort: ClientSort): boolean => sort === "name" || sort === "-name";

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

  async getForOwner(ownerId: string, id: string, tx?: DbExecutor): Promise<ClientRow> {
    const client = await this.clientsRepository.findByIdForOwner(ownerId, id, tx);
    if (!client) throw clientNotFound();
    return client;
  }

  async requireActiveForOwner(ownerId: string, id: string, tx?: DbExecutor): Promise<ClientRow> {
    const client = await this.getForOwner(ownerId, id, tx);
    if (client.status === "archived") throw new AppException(ClientsErrors.CLIENT_ARCHIVED);
    return client;
  }

  async getDisplayNamesForOwner(
    ownerId: string,
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const rows = await this.clientsRepository.findDisplayNamesForOwner(ownerId, [...new Set(ids)]);
    return new Map(rows.map((row) => [row.id, row.displayName]));
  }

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

  // The database's name check decides against the current row, so a concurrent update can't slip past it.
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

  async archive(ownerId: string, id: string): Promise<ClientRow> {
    return this.transition(ownerId, id, "archive");
  }

  async restore(ownerId: string, id: string): Promise<ClientRow> {
    return this.transition(ownerId, id, "restore");
  }

  // When the conditional update matches nothing, the client is already in the target status, so the reloaded row is the answer.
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
