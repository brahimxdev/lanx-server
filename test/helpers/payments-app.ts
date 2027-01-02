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
import { PaymentCheckoutsRepository } from "@/modules/payments/payment-checkouts.repository.js";
import { PaymentCheckoutsService } from "@/modules/payments/payment-checkouts.service.js";
import { PaymentsController } from "@/modules/payments/payments.controller.js";
import { PublicPaymentsController } from "@/modules/payments/payments.public.controller.js";
import { PaymentsRepository } from "@/modules/payments/payments.repository.js";
import { PaymentsService } from "@/modules/payments/payments.service.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { FakePaymentsGateway } from "../fakes/payments-gateway.js";
import type { TestDatabase } from "../setup/database.js";
import { type AuthTestApp, createAuthTestApp } from "./auth-app.js";
import { TestInvoicesModule } from "./invoices-app.js";

export const TEST_PAYMENTS_CONFIG: PaymentsConfig = {
  bachsApiKey: "sk_sandbox_test",
  bachsBaseUrl: "https://sandbox-api.bachs.io",
  bachsWebhookSecret: "whsec_test",
  platformFeeBps: 0,
  settingsUrl: "https://app.example.test/settings/payments",
};

@Module({
  imports: [TestInvoicesModule, UsersModule],
  controllers: [PaymentsController, PaymentAccountsController, PublicPaymentsController],
  providers: [
    PaymentsRepository,
    PaymentsService,
    PaymentAccountsRepository,
    PaymentAccountsService,
    PaymentCheckoutsRepository,
    PaymentCheckoutsService,
    { provide: PaymentsGateway, useClass: FakePaymentsGateway },
    { provide: paymentsConfig.KEY, useFactory: () => ({ ...TEST_PAYMENTS_CONFIG }) },
  ],
  exports: [PaymentsService],
})
export class TestPaymentsModule {}

export interface PaymentsTestApp extends AuthTestApp {
  gateway: FakePaymentsGateway;
  /** This app's own copy: a spec can change a value between tests. */
  config: { -readonly [K in keyof PaymentsConfig]: PaymentsConfig[K] };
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
  return {
    ...testApp,
    gateway: testApp.app.get(PaymentsGateway, { strict: false }),
    config: testApp.app.get(paymentsConfig.KEY, { strict: false }),
  };
};
