import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { relations } from "./relations.js";

export type Database = NodePgDatabase<typeof relations>;

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Anything queries can run on: the database or a transaction. Repository
 * methods take an optional `DbExecutor`, so callers can run them inside a
 * transaction they started.
 */
export type DbExecutor = Database | Transaction;
