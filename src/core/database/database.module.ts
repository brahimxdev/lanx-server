import { dbConfig, type DbConfig } from "@/config/index.js";
import { Module, type DynamicModule } from "@nestjs/common";
import { DrizzleModule } from "@nestjs/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { relations } from "./relations.js";

export type DatabaseRole = "api" | "worker";

@Module({})
export class DatabaseModule {
  static forRoot(role: DatabaseRole): DynamicModule {
    return {
      module: DatabaseModule,
      imports: [
        DrizzleModule.forRootAsync({
          inject: [dbConfig.KEY],
          useFactory: (db: DbConfig) => ({
            drizzle,
            relations,
            connection: db.url,
            application_name: `lanx:${role}`,
            max: db.pool.max,
            connectionTimeoutMillis: db.pool.connectionTimeoutMillis,
            idleTimeoutMillis: db.pool.idleTimeoutMillis,
            statement_timeout: db.pool.statementTimeoutMillis,
          }),
        }),
      ],
    };
  }
}
