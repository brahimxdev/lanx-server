import { Module } from "@nestjs/common";
import { InvoicesModule } from "@/modules/invoices/invoices.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { PaymentAccountsController } from "./payment-accounts.controller.js";
import { PaymentAccountsRepository } from "./payment-accounts.repository.js";
import { PaymentAccountsService } from "./payment-accounts.service.js";
import { PaymentCheckoutsRepository } from "./payment-checkouts.repository.js";
import { PaymentCheckoutsService } from "./payment-checkouts.service.js";
import { PaymentReturnsRepository } from "./payment-returns.repository.js";
import { PaymentsController } from "./payments.controller.js";
import { PublicPaymentsController } from "./payments.public.controller.js";
import { PaymentsRepository } from "./payments.repository.js";
import { PaymentsService } from "./payments.service.js";

@Module({
  imports: [InvoicesModule, UsersModule],
  controllers: [PaymentsController, PaymentAccountsController, PublicPaymentsController],
  providers: [
    PaymentsRepository,
    PaymentAccountsRepository,
    PaymentCheckoutsRepository,
    PaymentReturnsRepository,
    PaymentsService,
    PaymentAccountsService,
    PaymentCheckoutsService,
  ],
  exports: [PaymentsService, PaymentAccountsService],
})
export class PaymentsModule {}
