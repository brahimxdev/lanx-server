import { Module } from "@nestjs/common";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { ContractsService } from "@/modules/contracts/contracts.service.js";
import { MilestonesController } from "@/modules/projects/milestones.controller.js";
import { ProjectsController } from "@/modules/projects/projects.controller.js";
import { ProjectsRepository } from "@/modules/projects/projects.repository.js";
import { ProjectsService } from "@/modules/projects/projects.service.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";

// ProjectsModule imports ContractsModule, which needs storage disks the HTTP test app doesn't load.
@Module({
  imports: [ClientsModule],
  controllers: [ProjectsController, MilestonesController],
  providers: [ProjectsRepository, ProjectsService, { provide: ContractsService, useValue: {} }],
  exports: [ProjectsService],
})
export class TestProjectsModule {}

export const createProjectsTestApp = (db: TestDatabase): Promise<AuthTestApp> =>
  createAuthTestApp(db, {
    imports: [
      ActivityModule,
      TestProjectsModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });
