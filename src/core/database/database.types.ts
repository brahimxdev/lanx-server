import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { relations } from "./relations.js";

export type Database = NodePgDatabase<typeof relations>;

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type DbExecutor = Database | Transaction;
