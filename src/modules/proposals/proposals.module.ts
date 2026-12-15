import { Module } from "@nestjs/common";
import { ClientsModule } from "@/modules/clients/clients.module.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { ProposalsController } from "./proposals.controller.js";
import { PublicProposalsController } from "./proposals.public.controller.js";
import { ProposalsRepository } from "./proposals.repository.js";
import { ProposalsService } from "./proposals.service.js";

@Module({
  imports: [ClientsModule, UsersModule],
  controllers: [ProposalsController, PublicProposalsController],
  providers: [ProposalsRepository, ProposalsService],
  exports: [ProposalsService],
})
export class ProposalsModule {}
