import { Module } from "@nestjs/common";
import { ActivityModule } from "@/core/activity/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { PaymentsController } from "@/modules/payments/payments.controller.js";
import { PaymentsRepository } from "@/modules/payments/payments.repository.js";
import { PaymentsService } from "@/modules/payments/payments.service.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { TestInvoicesModule } from "./invoices-app.js";

@Module({
  imports: [TestInvoicesModule],
  controllers: [PaymentsController],
  providers: [PaymentsRepository, PaymentsService],
  exports: [PaymentsService],
})
export class TestPaymentsModule {}

export const createPaymentsTestApp = (db: TestDatabase): Promise<AuthTestApp> =>
  createAuthTestApp(db, {
    imports: [
      NumberingModule,
      ActivityModule,
      TestPaymentsModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });
