import { Module } from "@nestjs/common";
import { InvoicesModule } from "@/modules/invoices/invoices.module.js";
import { PaymentAccountsRepository } from "./payment-accounts.repository.js";
import { PaymentCheckoutsRepository } from "./payment-checkouts.repository.js";
import { PaymentReturnsRepository } from "./payment-returns.repository.js";
import { PaymentsController } from "./payments.controller.js";
import { PaymentsRepository } from "./payments.repository.js";
import { PaymentsService } from "./payments.service.js";

@Module({
  imports: [InvoicesModule],
  controllers: [PaymentsController],
  providers: [
    PaymentsRepository,
    PaymentAccountsRepository,
    PaymentCheckoutsRepository,
    PaymentReturnsRepository,
    PaymentsService,
  ],
  exports: [PaymentsService],
})
export class PaymentsModule {}
