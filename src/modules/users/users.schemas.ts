import { z } from "zod";
import { uuid } from "@/core/http/index.js";
import { isSupportedTimezone } from "./domain/timezones.js";

export const timezone = z.string().max(64).refine(isSupportedTimezone, "Unknown timezone");

export const userResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  timezone: z.string(),
  emailVerified: z.boolean(),
  emailVerifiedAt: z.iso.datetime().nullable(),
  hasPassword: z.boolean(),
  avatarUrl: z.url().nullable(),
  avatarFileId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type UserResponse = z.infer<typeof userResponseSchema>;

/** `PATCH /me` (TRD §6). `avatarFileId: null` removes the avatar. */
export const updateProfileRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    timezone: timezone.optional(),
    avatarFileId: uuid.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

/**
 * `PATCH /me/business` (TRD §6). A missing field stays unchanged, `null` clears it and `""` is
 * stored as `null`. `country` must already be uppercase: it is refused, not transformed.
 */
export const updateBusinessProfileRequestSchema = z.strictObject({
  businessName: optionalText(200),
  legalName: optionalText(200),
  taxId: optionalText(50),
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
  phone: optionalText(40),
  website: z
    .url({ protocol: /^https?$/ })
    .max(200)
    .nullable()
    .optional(),
  logoFileId: uuid.nullable().optional(),
});
export type UpdateBusinessProfileRequest = z.infer<typeof updateBusinessProfileRequestSchema>;

export const businessProfileResponseSchema = z.object({
  businessName: z.string().nullable(),
  legalName: z.string().nullable(),
  taxId: z.string().nullable(),
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  postalCode: z.string().nullable(),
  country: z.string().length(2).nullable(),
  phone: z.string().nullable(),
  website: z.url().nullable(),
  logoUrl: z.url().nullable(),
  logoFileId: z.uuid().nullable(),
  updatedAt: z.iso.datetime().nullable(),
});
export type BusinessProfileResponse = z.infer<typeof businessProfileResponseSchema>;
