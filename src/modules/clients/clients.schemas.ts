import { z } from "zod";
import { listResponseSchema, paginationQuery } from "@/core/http/index.js";
import { CLIENT_STATUSES } from "./domain/client-status.js";

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

/**
 * The optional contact fields shared by create and update (TRD §6). A missing field stays
 * unchanged, `null` clears it and `""` is stored as `null` (`toClientPatch`). `country` must
 * already be uppercase: it is refused, not transformed.
 */
const clientFields = {
  contactName: optionalText(200),
  email: z.email().max(254).nullable().optional(),
  phone: optionalText(40),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/, "ISO 3166-1 alpha-2, uppercase")
    .nullable()
    .optional(),
  taxId: optionalText(50),
  notes: optionalText(5000),
};

/** The owner's view of a client. `notes` is private: never put this shape on a public DTO. */
export const clientResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(CLIENT_STATUSES),
  name: z.string(),
  contactName: z.string().nullable(),
  email: z.email().nullable(),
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

/** `POST /clients` (TRD §6). */
export const createClientRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  ...clientFields,
});
export type CreateClientRequest = z.infer<typeof createClientRequestSchema>;

/** `PATCH /clients/:id` (TRD §6). `name` can't be cleared, so it isn't nullable. */
export const updateClientRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200).optional(),
    ...clientFields,
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateClientRequest = z.infer<typeof updateClientRequestSchema>;

/** The sorts `GET /clients` accepts (TRD §6). `createdAt` sorts order by the UUIDv7 `id`. */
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
