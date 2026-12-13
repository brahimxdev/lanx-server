import { Module } from "@nestjs/common";
import { QueueModule } from "@/core/queues/index.js";
import { AuthMaintenanceProcessor } from "./auth-maintenance.processor.js";
import { authMaintenanceQueue } from "./auth.queue.js";
import { AuthRepository } from "./auth.repository.js";
import { AuthMaintenanceScheduler } from "./auth.scheduler.js";

@Module({
  imports: [QueueModule.register(authMaintenanceQueue)],
  providers: [AuthRepository, AuthMaintenanceProcessor, AuthMaintenanceScheduler],
})
export class AuthWorkerModule {}
