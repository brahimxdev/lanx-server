import { Processor } from "@nestjs/bullmq";
import { type JobHandlers, QueueProcessor } from "@/core/queues/index.js";
import { ProposalsMaintenanceService } from "./proposals-maintenance.service.js";
import { proposalsMaintenanceQueue, type ProposalsMaintenanceQueue } from "./proposals.queue.js";

@Processor(proposalsMaintenanceQueue.name, { concurrency: 1 })
export class ProposalsMaintenanceProcessor extends QueueProcessor<ProposalsMaintenanceQueue> {
  protected readonly definition = proposalsMaintenanceQueue;

  protected readonly handlers: JobHandlers<ProposalsMaintenanceQueue> = {
    "expire-sent": (_data, { signal }) => this.proposalsMaintenanceService.expireSent(signal),
  };

  constructor(private readonly proposalsMaintenanceService: ProposalsMaintenanceService) {
    super();
  }
}
