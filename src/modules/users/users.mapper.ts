import { OTHER_PROFESSION, professionLabel } from "@/core/reference/index.js";
import type { BusinessProfilePatch } from "./users.repository.js";
import type {
  BusinessProfileResponse,
  UpdateBusinessProfileRequest,
  UserResponse,
} from "./users.schemas.js";
import type { BusinessProfileRow, UserRow } from "./users.tables.js";

/** The public shape of a user. `password_hash` is never mapped: `hasPassword` is derived from it. */
export const toUserResponse = (row: UserRow, avatarUrl: string | null): UserResponse => ({
  id: row.id,
  email: row.email,
  firstName: row.firstName,
  lastName: row.lastName,
  timezone: row.timezone,
  emailVerified: row.emailVerifiedAt !== null,
  emailVerifiedAt: row.emailVerifiedAt?.toISOString() ?? null,
  hasPassword: row.passwordHash !== null,
  avatarUrl,
  avatarFileId: row.avatarFileId,
  createdAt: row.createdAt.toISOString(),
});

/** The business profile, or every field `null` (and `updatedAt: null`) before the first `PATCH`. */
export const toBusinessProfileResponse = (
  row: BusinessProfileRow | null,
  logoUrl: string | null,
): BusinessProfileResponse => ({
  businessName: row?.businessName ?? null,
  legalName: row?.legalName ?? null,
  taxId: row?.taxId ?? null,
  addressLine1: row?.addressLine1 ?? null,
  addressLine2: row?.addressLine2 ?? null,
  city: row?.city ?? null,
  region: row?.region ?? null,
  postalCode: row?.postalCode ?? null,
  country: row?.country ?? null,
  phone: row?.phone ?? null,
  website: row?.website ?? null,
  profession: row?.profession ?? null,
  professionOther: row?.professionOther ?? null,
  professionLabel: professionLabel(row?.profession ?? null, row?.professionOther ?? null),
  logoUrl,
  logoFileId: row?.logoFileId ?? null,
  updatedAt: row?.updatedAt.toISOString() ?? null,
});

/**
 * The text columns of a `PATCH /me/business` body, for `upsertBusinessProfile`. Only the fields
 * present are set; `""` (after the schema's trim) is stored as `null`. `logoFileId` is handled
 * apart, through `setLogo`.
 *
 * Choosing a profession other than `other` (or clearing it) clears `professionOther` too, unless
 * the body sets it: then `business_profiles_profession_other_check` refuses the pair.
 */
export const toBusinessProfilePatch = ({
  logoFileId: _logo,
  ...fields
}: UpdateBusinessProfileRequest): BusinessProfilePatch => {
  const patch = Object.fromEntries(
    Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, value === "" ? null : value]),
  ) as BusinessProfilePatch;
  if (
    patch.profession !== undefined &&
    patch.profession !== OTHER_PROFESSION &&
    patch.professionOther === undefined
  ) {
    patch.professionOther = null;
  }
  return patch;
};
