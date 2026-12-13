import { customType } from "drizzle-orm/pg-core";

/**
 * Postgres `citext`: case-insensitive comparison and uniqueness, used for emails. The extension
 * is created by the `auth_users` migration.
 */
export const citext = customType<{ data: string }>({ dataType: () => "citext" });
