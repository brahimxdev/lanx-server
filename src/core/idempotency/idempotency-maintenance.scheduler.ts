import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import {
  idempotencyMaintenanceQueue,
  type IdempotencyMaintenanceQueue,
} from "./idempotency-maintenance.queue.js";

@Injectable()
export class IdempotencyMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(idempotencyMaintenanceQueue)
    private readonly producer: QueueProducer<IdempotencyMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "idempotency-prune",
      { pattern: "15 * * * *", tz: "UTC" },
      { name: "prune", data: {} },
    );
  }
}
