import { Module } from "@nestjs/common";
import { mailQueue } from "@/core/mail/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { ProposalsHandlers } from "./proposals.handlers.js";
import { ProposalsRepository } from "./proposals.repository.js";

@Module({
  imports: [UsersModule, QueueModule.register(mailQueue)],
  providers: [ProposalsRepository, ProposalsHandlers],
})
export class ProposalsWorkerModule {}
