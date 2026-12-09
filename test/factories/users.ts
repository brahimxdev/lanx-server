import { randomUUID } from "node:crypto";
import type { DbExecutor } from "@/core/database/database.types.js";
import { type UserRow, users } from "@/modules/users/users.tables.js";

export const insertUser = async (
  db: DbExecutor,
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<UserRow> => {
  const [user] = await db
    .insert(users)
    .values({ email: `user-${randomUUID()}@example.test`, name: "Test User", ...overrides })
    .returning();
  if (!user) throw new Error("insertUser returned no row");
  return user;
};
