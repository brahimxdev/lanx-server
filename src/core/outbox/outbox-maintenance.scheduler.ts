import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { outboxMaintenanceQueue, type OutboxMaintenanceQueue } from "./outbox-maintenance.queue.js";

@Injectable()
export class OutboxMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(outboxMaintenanceQueue)
    private readonly producer: QueueProducer<OutboxMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "outbox-prune",
      { pattern: "0 3 * * *", tz: "UTC" },
      { name: "prune", data: {} },
    );
  }
}
