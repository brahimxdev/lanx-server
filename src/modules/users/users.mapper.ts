import { OTHER_PROFESSION, professionLabel } from "@/core/reference/index.js";
import { DEFAULT_PAYMENT_TERMS_DAYS } from "./domain/payment-terms.js";
import type { BusinessProfilePatch } from "./users.repository.js";
import type {
  BusinessProfileResponse,
  UpdateBusinessProfileRequest,
  UserResponse,
} from "./users.schemas.js";
import type { BusinessProfileRow, UserRow } from "./users.tables.js";

// password_hash is never mapped.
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
  paymentTermsDays: row?.paymentTermsDays ?? DEFAULT_PAYMENT_TERMS_DAYS,
  logoUrl,
  logoFileId: row?.logoFileId ?? null,
  updatedAt: row?.updatedAt.toISOString() ?? null,
});

// A profession other than "other" clears professionOther unless the body sets it; then the DB check refuses the pair.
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
