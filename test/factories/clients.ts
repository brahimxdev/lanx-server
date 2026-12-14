import { randomUUID } from "node:crypto";
import type { DbExecutor } from "@/core/database/database.types.js";
import type { NewClient } from "@/modules/clients/clients.repository.js";
import { type ClientRow, clients, type NewClientRow } from "@/modules/clients/clients.tables.js";

/** Input for `ClientsRepository.insert`: a client with every contact field filled in. */
export const buildClient = (ownerId: string, overrides: Partial<NewClient> = {}): NewClient => ({
  companyName: "Acme Ltd",
  firstName: "Ada",
  lastName: "Obi",
  email: `ada-${randomUUID()}@acme.example`,
  phone: "+234 801 234 5678",
  addressLine1: "12 Marina Road",
  addressLine2: null,
  city: "Lagos",
  region: "Lagos",
  postalCode: "101001",
  country: "NG",
  taxId: "12345678-0001",
  notes: "Prefers invoices on the 1st.",
  ...overrides,
  ownerId,
});

/** Inserts a row in any state, for tests that need one the API can't create directly. */
export const insertClient = async (
  db: DbExecutor,
  ownerId: string,
  overrides: Partial<NewClientRow> = {},
): Promise<ClientRow> => {
  const [row] = await db
    .insert(clients)
    .values({ ...buildClient(ownerId), ...overrides, ownerId })
    .returning();
  if (!row) throw new Error("insertClient returned no row");
  return row;
};

/** An archived client: `status` and `archived_at` together (`clients_archived_check`). */
export const insertArchivedClient = async (
  db: DbExecutor,
  ownerId: string,
  overrides: Partial<NewClientRow> = {},
): Promise<ClientRow> =>
  insertClient(db, ownerId, { status: "archived", archivedAt: new Date(), ...overrides });
