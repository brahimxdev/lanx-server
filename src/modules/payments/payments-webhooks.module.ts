import { Module } from "@nestjs/common";
import { WebhooksModule } from "@nestjs/webhooks";
import { paymentsConfig, type PaymentsConfig } from "@/config/index.js";
import { BACHS_WEBHOOK_TOLERANCE_SECONDS, BachsWebhookScheme } from "@/core/bachs/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { paymentsSyncQueue } from "./payments.queue.js";
import { PaymentsWebhooksController } from "./payments.webhooks.controller.js";
import { PaymentsWebhooksService } from "./payments-webhooks.service.js";

// Api only, apart from PaymentsModule: the worker imports that one and has no WebhooksModule.
@Module({
  imports: [
    WebhooksModule.forRootAsync({
      outgoing: false,
      inject: [paymentsConfig.KEY],
      useFactory: (config: PaymentsConfig) => ({
        receivers: {
          bachs: {
            scheme: new BachsWebhookScheme(),
            // An empty secret stops the boot.
            secret: config.bachsWebhookSecret ?? "",
            tolerance: `${BACHS_WEBHOOK_TOLERANCE_SECONDS}s`,
          },
        },
      }),
    }),
    QueueModule.register(paymentsSyncQueue),
  ],
  controllers: [PaymentsWebhooksController],
  providers: [PaymentsWebhooksService],
})
export class PaymentsWebhooksModule {}
