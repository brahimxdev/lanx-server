import { z } from "zod";
import { countryCode, listResponseSchema, paginationQuery } from "@/core/http/index.js";
import { CLIENT_STATUSES } from "./domain/client-status.js";

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

/**
 * The fields shared by create and update (TRD §6). A missing field stays unchanged, `null` clears
 * it and `""` is stored as `null` (`toClientPatch`). `country` must be an assigned ISO
 * code, already uppercase (`countryCode`): `ng` or `UK` is refused, not transformed. A client always keeps `companyName` or `firstName`: create refines
 * it, and an update that would clear both is refused by `clients_name_required_check`.
 */
const clientFields = {
  companyName: optionalText(200),
  firstName: optionalText(100),
  lastName: optionalText(100),
  email: z.email().max(254).optional(),
  phone: optionalText(40),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: countryCode.nullable().optional(),
  taxId: optionalText(50),
  notes: optionalText(5000),
};

/** The owner's view of a client. `notes` is private: never put this shape on a public DTO. */
export const clientResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(CLIENT_STATUSES),
  companyName: z.string().nullable(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  /** The company, else the person's full name: what lists show and `sort=name` orders by. */
  displayName: z.string(),
  email: z.email(),
  phone: z.string().nullable(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  postalCode: z.string().nullable(),
  country: z.string().length(2).nullable(),
  taxId: z.string().nullable(),
  notes: z.string().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ClientResponse = z.infer<typeof clientResponseSchema>;

/** Says which fields a client needs: one of them must be set. */
export const CLIENT_NAME_REQUIRED = "Set companyName or firstName";

/** `POST /clients` (TRD §6). A company, a person, or both: `companyName` or `firstName`. */
export const createClientRequestSchema = z
  .strictObject({ ...clientFields, email: z.email().max(254) })
  .refine((body) => Boolean(body.companyName || body.firstName), {
    message: CLIENT_NAME_REQUIRED,
    path: ["companyName"],
  });
export type CreateClientRequest = z.infer<typeof createClientRequestSchema>;

/** `PATCH /clients/:id` (TRD §6). Clearing both `companyName` and `firstName` is a `422`. */
export const updateClientRequestSchema = z
  .strictObject(clientFields)
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateClientRequest = z.infer<typeof updateClientRequestSchema>;

/**
 * The sorts `GET /clients` accepts (TRD §6). `name` sorts order by `displayName`; `createdAt` sorts
 * by the UUIDv7 `id`.
 */
export const CLIENT_SORTS = ["name", "-name", "createdAt", "-createdAt"] as const;
export type ClientSort = (typeof CLIENT_SORTS)[number];

/** `GET /clients` (TRD §6). Strict: an unknown parameter (`?stauts=`) is a `422`. */
export const listClientsQuerySchema = z.strictObject({
  ...paginationQuery.shape,
  status: z.enum([...CLIENT_STATUSES, "all"]).default("active"),
  q: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(CLIENT_SORTS).default("name"),
});
export type ListClientsQuery = z.infer<typeof listClientsQuerySchema>;

export const listClientsResponseSchema = listResponseSchema(clientResponseSchema);
export type ListClientsResponse = z.infer<typeof listClientsResponseSchema>;
