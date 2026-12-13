import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { authMaintenanceQueue, type AuthMaintenanceQueue } from "./auth.queue.js";

/**
 * Upserts the prune scheduler when the worker boots. The scheduler id is the identity, so
 * restarts and extra workers don't add schedulers.
 */
@Injectable()
export class AuthMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(authMaintenanceQueue)
    private readonly producer: QueueProducer<AuthMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "auth-prune-expired",
      { pattern: "30 3 * * *", tz: "UTC" },
      { name: "prune-expired", data: {} },
    );
  }
}
