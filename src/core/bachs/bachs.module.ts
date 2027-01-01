import { Global, Module } from "@nestjs/common";
import { BachsPaymentsGateway } from "./bachs-payments-gateway.js";
import { PaymentsGateway } from "./payments-gateway.js";

@Global()
@Module({
  providers: [{ provide: PaymentsGateway, useClass: BachsPaymentsGateway }],
  exports: [PaymentsGateway],
})
export class BachsModule {}
