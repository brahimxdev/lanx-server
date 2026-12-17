import { Module } from "@nestjs/common";
import { getDrizzleToken } from "@nestjs/drizzle";
import { InMemoryDisk } from "@nestjs/storage";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import type { Database } from "@/core/database/database.types.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { DomainEvents, OutboxCoreModule } from "@/core/outbox/index.js";
import { Clock } from "@/core/time/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { ContractsController } from "@/modules/contracts/contracts.controller.js";
import { PublicContractsController } from "@/modules/contracts/contracts.public.controller.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { FilesRepository } from "@/modules/files/files.repository.js";
import { FilesService } from "@/modules/files/files.service.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { TEST_STORAGE_CONFIG } from "../fakes/storage-config.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";

export const TEST_SIGNED_URL_BASE = "https://storage.example.test/signed";

// ContractsModule imports FilesModule, whose disks the HTTP test app doesn't load: an in-memory one stands in.
@Module({
  imports: [ClientsModule, ProposalsModule, UsersModule, OutboxCoreModule.forRoot("api")],
  controllers: [ContractsController, PublicContractsController],
  providers: [
    ContractsRepository,
    ContractsService,
    {
      provide: FilesService,
      inject: [getDrizzleToken(), Clock, DomainEvents],
      useFactory: (database: Database, clock: Clock, events: DomainEvents) =>
        new FilesService(
          database,
          new FilesRepository(database),
          new InMemoryDisk({
            signedUrls: { baseUrl: TEST_SIGNED_URL_BASE, keys: ["k".repeat(32)] },
          }),
          clock,
          TEST_STORAGE_CONFIG,
          { ownerQuotaBytes: 1024 * 1024 * 1024, maxPendingUploads: 20 },
          events,
        ),
    },
  ],
})
class TestContractsModule {}

export const createContractsTestApp = (db: TestDatabase): Promise<AuthTestApp> =>
  createAuthTestApp(db, {
    profile: true,
    imports: [
      NumberingModule,
      ActivityModule,
      TestContractsModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });
