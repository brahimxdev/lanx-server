import { Module } from "@nestjs/common";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { InvoicesController } from "@/modules/invoices/invoices.controller.js";
import { InvoicesRepository } from "@/modules/invoices/invoices.repository.js";
import { InvoicesService } from "@/modules/invoices/invoices.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { TestProjectsModule } from "./projects-app.js";

// InvoicesModule imports FilesModule, whose storage disks the HTTP test app doesn't load.
@Module({
  imports: [ClientsModule, UsersModule, TestProjectsModule],
  controllers: [InvoicesController],
  providers: [InvoicesRepository, InvoicesService],
  exports: [InvoicesService],
})
export class TestInvoicesModule {}

export const createInvoicesTestApp = (db: TestDatabase): Promise<AuthTestApp> =>
  createAuthTestApp(db, {
    imports: [
      NumberingModule,
      ActivityModule,
      TestInvoicesModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });
