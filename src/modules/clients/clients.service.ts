import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Database } from "@/core/database/database.types.js";
import { Clock } from "@/core/time/index.js";
import { ClientsRepository } from "./clients.repository.js";

/** Create, read, update (03-03), list (03-04), archive, restore and the consumer API (03-05). */
@Injectable()
export class ClientsService {
  // `protected` until 03-03 uses them: `noUnusedLocals` rejects unread private fields.
  constructor(
    @InjectDrizzle() protected readonly db: Database,
    protected readonly clientsRepository: ClientsRepository,
    protected readonly clock: Clock,
  ) {}
}
