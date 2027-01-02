import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { PaymentsModule } from "./payments.module.js";
import { PaymentsSyncProcessor } from "./payments.processors.js";
import { paymentsSyncQueue } from "./payments.queue.js";

@Module({
  imports: [PaymentsModule, QueueModule.register(paymentsSyncQueue)],
  providers: [PaymentsSyncProcessor],
})
export class PaymentsWorkerModule {}
