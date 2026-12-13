import type { UserResponse } from "./users.schemas.js";
import type { UserRow } from "./users.tables.js";

/** The public shape of a user. `password_hash` is never mapped: `hasPassword` is derived from it. */
export const toUserResponse = (row: UserRow, avatarUrl: string | null): UserResponse => ({
  id: row.id,
  email: row.email,
  name: row.name,
  timezone: row.timezone,
  emailVerified: row.emailVerifiedAt !== null,
  emailVerifiedAt: row.emailVerifiedAt?.toISOString() ?? null,
  hasPassword: row.passwordHash !== null,
  avatarUrl,
  avatarFileId: row.avatarFileId,
  createdAt: row.createdAt.toISOString(),
});
