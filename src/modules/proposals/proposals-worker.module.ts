import { Module } from "@nestjs/common";
import { mailQueue } from "@/core/mail/index.js";
import { QueueModule } from "@/core/queues/index.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { ProposalsMaintenanceService } from "./proposals-maintenance.service.js";
import { ProposalsHandlers } from "./proposals.handlers.js";
import { ProposalsMaintenanceProcessor } from "./proposals.processors.js";
import { proposalsMaintenanceQueue } from "./proposals.queue.js";
import { ProposalsRepository } from "./proposals.repository.js";
import { ProposalsMaintenanceScheduler } from "./proposals.scheduler.js";

@Module({
  imports: [UsersModule, QueueModule.register(mailQueue, proposalsMaintenanceQueue)],
  providers: [
    ProposalsRepository,
    ProposalsHandlers,
    ProposalsMaintenanceService,
    ProposalsMaintenanceProcessor,
    ProposalsMaintenanceScheduler,
  ],
})
export class ProposalsWorkerModule {}
