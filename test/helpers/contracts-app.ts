import { Module } from "@nestjs/common";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { ContractsController } from "@/modules/contracts/contracts.controller.js";
import { PublicContractsController } from "@/modules/contracts/contracts.public.controller.js";
import { ContractsRepository } from "@/modules/contracts/contracts.repository.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { inMemoryFilesService } from "./files-service.js";

// ContractsModule imports FilesModule, whose disks the HTTP test app doesn't load: an in-memory one stands in.
@Module({
  imports: [ClientsModule, ProposalsModule, UsersModule, OutboxCoreModule.forRoot("api")],
  controllers: [ContractsController, PublicContractsController],
  providers: [ContractsRepository, ContractsService, inMemoryFilesService],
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
