import { z } from "zod";
import { countryCode, professionCode, uuid } from "@/core/http/index.js";
import { isSupportedTimezone } from "./domain/timezones.js";

export const timezone = z.string().max(64).refine(isSupportedTimezone, "Unknown timezone");

/** `users_first_name_length_check`: required, 1 to 100 characters after trimming. */
export const firstName = z.string().trim().min(1).max(100);
/** Optional. `null` or `""` (after trimming) clears it. */
export const lastName = z.string().trim().max(100).nullable().optional();

export const userResponseSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  firstName: z.string(),
  lastName: z.string().nullable(),
  timezone: z.string(),
  emailVerified: z.boolean(),
  emailVerifiedAt: z.iso.datetime().nullable(),
  hasPassword: z.boolean(),
  avatarUrl: z.url().nullable(),
  avatarFileId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
});
export type UserResponse = z.infer<typeof userResponseSchema>;

/**
 * `PATCH /me` (TRD §6). `firstName` can't be cleared; `lastName: null` (or `""`) clears it.
 * `avatarFileId: null` removes the avatar.
 */
export const updateProfileRequestSchema = z
  .strictObject({
    firstName: firstName.optional(),
    lastName,
    timezone: timezone.optional(),
    avatarFileId: uuid.nullable().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

export const updateBusinessProfileRequestSchema = z.strictObject({
  businessName: optionalText(200),
  legalName: optionalText(200),
  taxId: optionalText(50),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: countryCode.nullable().optional(),
  phone: optionalText(40),
  website: z
    .url({ protocol: /^https?$/ })
    .max(200)
    .nullable()
    .optional(),
  profession: professionCode.nullable().optional(),
  professionOther: optionalText(100),
  logoFileId: uuid.nullable().optional(),
});
export type UpdateBusinessProfileRequest = z.infer<typeof updateBusinessProfileRequestSchema>;

/** Why a `professionOther` was refused: it only goes with `profession: "other"`. */
export const PROFESSION_OTHER_NEEDS_OTHER = 'Only allowed with profession "other"';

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
  profession: z.string().nullable(),
  professionOther: z.string().nullable(),
  /** What documents print: the profession's label, or `professionOther` for `other`. */
  professionLabel: z.string().nullable(),
  logoUrl: z.url().nullable(),
  logoFileId: z.uuid().nullable(),
  updatedAt: z.iso.datetime().nullable(),
});
export type BusinessProfileResponse = z.infer<typeof businessProfileResponseSchema>;
