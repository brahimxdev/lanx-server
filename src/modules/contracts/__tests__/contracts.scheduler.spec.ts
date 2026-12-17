import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { contractsMaintenanceQueue, type ContractsMaintenanceQueue } from "../contracts.queue.js";
import { ContractsMaintenanceScheduler } from "../contracts.scheduler.js";

describe("ContractsMaintenanceScheduler", () => {
  it("upserts the PDF reconcile scheduler every 15 minutes, UTC", async () => {
    const producer = new FakeQueueProducer<ContractsMaintenanceQueue>();

    await new ContractsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "contracts-reconcile-pdf": {
        repeat: { pattern: "*/15 * * * *", tz: "UTC" },
        job: { name: "reconcile-pdf", data: {} },
      },
    });
  });

  it("leaves exactly one scheduler after a restart and a second worker", async () => {
    const producer = new FakeQueueProducer<ContractsMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new ContractsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(producer.schedulers.size).toBe(1);
  });

  it("schedules every job the maintenance queue defines", async () => {
    const producer = new FakeQueueProducer<ContractsMaintenanceQueue>();

    await new ContractsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name);
    expect(scheduled).toEqual(Object.keys(contractsMaintenanceQueue.jobs));
  });
});
