import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { proposalsMaintenanceQueue, type ProposalsMaintenanceQueue } from "./proposals.queue.js";

// The scheduler id is the identity, so restarts and extra workers don't add schedulers.
@Injectable()
export class ProposalsMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(proposalsMaintenanceQueue)
    private readonly producer: QueueProducer<ProposalsMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "proposals-expire",
      { pattern: "5 * * * *", tz: "UTC" },
      { name: "expire-sent", data: {} },
    );
  }
}
