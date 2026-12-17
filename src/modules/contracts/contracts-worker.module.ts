import { Module } from "@nestjs/common";
import { ContractsHandlers } from "./contracts.handlers.js";
import { ContractsModule } from "./contracts.module.js";

@Module({
  imports: [ContractsModule],
  providers: [ContractsHandlers],
})
export class ContractsWorkerModule {}
