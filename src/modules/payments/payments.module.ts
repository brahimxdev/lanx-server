import { Module } from "@nestjs/common";
import { InvoicesModule } from "@/modules/invoices/invoices.module.js";
import { PaymentsController } from "./payments.controller.js";
import { PaymentsRepository } from "./payments.repository.js";
import { PaymentsService } from "./payments.service.js";

@Module({
  imports: [InvoicesModule],
  controllers: [PaymentsController],
  providers: [PaymentsRepository, PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
