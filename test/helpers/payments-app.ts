import { Module } from "@nestjs/common";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import { ActivityModule } from "@/core/activity/index.js";
import { PaymentsGateway } from "@/core/bachs/index.js";
import { IdempotencyCoreModule } from "@/core/idempotency/index.js";
import { NumberingModule } from "@/core/numbering/index.js";
import { OutboxCoreModule } from "@/core/outbox/index.js";
import { PaymentAccountsController } from "@/modules/payments/payment-accounts.controller.js";
import { PaymentAccountsRepository } from "@/modules/payments/payment-accounts.repository.js";
import { PaymentAccountsService } from "@/modules/payments/payment-accounts.service.js";
import { PaymentsController } from "@/modules/payments/payments.controller.js";
import { PaymentsRepository } from "@/modules/payments/payments.repository.js";
import { PaymentsService } from "@/modules/payments/payments.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { FakePaymentsGateway } from "../fakes/payments-gateway.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { TestInvoicesModule } from "./invoices-app.js";

const TEST_PAYMENTS_CONFIG: PaymentsConfig = {
  bachsApiKey: "sk_sandbox_test",
  bachsBaseUrl: "https://sandbox-api.bachs.io",
  platformFeeBps: 0,
  settingsUrl: "https://app.example.test/settings/payments",
};

@Module({
  imports: [TestInvoicesModule, UsersModule],
  controllers: [PaymentsController, PaymentAccountsController],
  providers: [
    PaymentsRepository,
    PaymentsService,
    PaymentAccountsRepository,
    PaymentAccountsService,
    { provide: PaymentsGateway, useClass: FakePaymentsGateway },
    { provide: paymentsConfig.KEY, useValue: TEST_PAYMENTS_CONFIG },
  ],
  exports: [PaymentsService],
})
export class TestPaymentsModule {}

export interface PaymentsTestApp extends AuthTestApp {
  gateway: FakePaymentsGateway;
}

export const createPaymentsTestApp = async (db: TestDatabase): Promise<PaymentsTestApp> => {
  const testApp = await createAuthTestApp(db, {
    imports: [
      NumberingModule,
      ActivityModule,
      TestPaymentsModule,
      OutboxCoreModule.forRoot("api"),
      IdempotencyCoreModule.forRoot("api"),
    ],
  });
  return { ...testApp, gateway: testApp.app.get(PaymentsGateway, { strict: false }) };
};
