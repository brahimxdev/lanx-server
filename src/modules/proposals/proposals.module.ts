import { Module } from "@nestjs/common";
import { ProposalsRepository } from "./proposals.repository.js";

@Module({
  providers: [ProposalsRepository],
})
export class ProposalsModule {}
