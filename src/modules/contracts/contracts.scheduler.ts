import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { InjectProducer, QueueProducer } from "@/core/queues/index.js";
import { contractsMaintenanceQueue, type ContractsMaintenanceQueue } from "./contracts.queue.js";

@Injectable()
export class ContractsMaintenanceScheduler implements OnApplicationBootstrap {
  constructor(
    @InjectProducer(contractsMaintenanceQueue)
    private readonly producer: QueueProducer<ContractsMaintenanceQueue>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.producer.schedule(
      "contracts-reconcile-pdf",
      { pattern: "*/15 * * * *", tz: "UTC" },
      { name: "reconcile-pdf", data: {} },
    );
  }
}
