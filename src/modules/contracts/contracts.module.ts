import { Module } from "@nestjs/common";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { FilesModule } from "@/modules/files/files.module.js";
import { ProposalsModule } from "@/modules/proposals/proposals.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { ContractsController } from "./contracts.controller.js";
import { PublicContractsController } from "./contracts.public.controller.js";
import { ContractsRepository } from "./contracts.repository.js";
import { ContractsService } from "./contracts.service.js";

@Module({
  imports: [ClientsModule, UsersModule, ProposalsModule, FilesModule],
  controllers: [ContractsController, PublicContractsController],
  providers: [ContractsRepository, ContractsService],
  exports: [ContractsService],
})
export class ContractsModule {}
