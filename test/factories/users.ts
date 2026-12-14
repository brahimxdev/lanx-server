import { randomUUID } from "node:crypto";
import type { DbExecutor } from "@/core/database/database.types.js";
import {
  type BusinessProfileRow,
  businessProfiles,
  type NewBusinessProfileRow,
  type NewUserRow,
  type UserRow,
  users,
} from "@/modules/users/users.tables.js";

/** An unverified user without a password, unless `overrides` says otherwise. */
export const insertUser = async (
  db: DbExecutor,
  overrides: Partial<NewUserRow> = {},
): Promise<UserRow> => {
  const [user] = await db
    .insert(users)
    .values({
      email: `user-${randomUUID()}@example.test`,
      firstName: "Test",
      lastName: "User",
      emailVerifiedAt: null,
      passwordHash: null,
      ...overrides,
    })
    .returning();
  if (!user) throw new Error("insertUser returned no row");
  return user;
};

/** A user whose email is verified. */
export const insertVerifiedUser = async (
  db: DbExecutor,
  overrides: Partial<NewUserRow> = {},
): Promise<UserRow> => insertUser(db, { emailVerifiedAt: new Date(), ...overrides });

export const insertBusinessProfile = async (
  db: DbExecutor,
  ownerId: string,
  overrides: Partial<NewBusinessProfileRow> = {},
): Promise<BusinessProfileRow> => {
  const [row] = await db
    .insert(businessProfiles)
    .values({ businessName: "Test Studio", country: "NG", ...overrides, ownerId })
    .returning();
  if (!row) throw new Error("insertBusinessProfile returned no row");
  return row;
};
