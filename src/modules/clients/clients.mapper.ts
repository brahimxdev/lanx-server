import type { Page } from "@/core/http/index.js";
import type { ClientPatch } from "./clients.repository.js";
import type {
  ClientResponse,
  ListClientsResponse,
  CreateClientRequest,
  UpdateClientRequest,
} from "./clients.schemas.js";
import type { ClientRow } from "./clients.tables.js";

/** The owner's view of a client, dates as ISO strings. */
export const toClientResponse = (row: ClientRow): ClientResponse => ({
  id: row.id,
  status: row.status,
  name: row.name,
  contactName: row.contactName,
  email: row.email,
  phone: row.phone,
  addressLine1: row.addressLine1,
  addressLine2: row.addressLine2,
  city: row.city,
  region: row.region,
  postalCode: row.postalCode,
  country: row.country,
  taxId: row.taxId,
  notes: row.notes,
  archivedAt: row.archivedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** A page of clients, as `GET /clients` returns it. */
export const toClientListResponse = (page: Page<ClientRow>): ListClientsResponse => ({
  data: page.data.map(toClientResponse),
  nextCursor: page.nextCursor,
});

/**
 * The columns a create or update body sets. Only the fields present are kept; `""` (after the
 * schema's trim) is stored as `null`. Never carries `status` or `archivedAt` (TRD §9 row 5).
 */
export const toClientPatch = (body: CreateClientRequest | UpdateClientRequest): ClientPatch =>
  Object.fromEntries(
    Object.entries(body)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, value === "" ? null : value]),
  ) as ClientPatch;
