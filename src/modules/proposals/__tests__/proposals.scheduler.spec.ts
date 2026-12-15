import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { proposalsMaintenanceQueue, type ProposalsMaintenanceQueue } from "../proposals.queue.js";
import { ProposalsMaintenanceScheduler } from "../proposals.scheduler.js";

describe("ProposalsMaintenanceScheduler", () => {
  it("upserts the expiry scheduler at five past every hour, UTC", async () => {
    const producer = new FakeQueueProducer<ProposalsMaintenanceQueue>();

    await new ProposalsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "proposals-expire": {
        repeat: { pattern: "5 * * * *", tz: "UTC" },
        job: { name: "expire-sent", data: {} },
      },
    });
  });

  it("leaves exactly one scheduler after a restart and a second worker", async () => {
    const producer = new FakeQueueProducer<ProposalsMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new ProposalsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(producer.schedulers.size).toBe(1);
  });

  it("schedules every job the maintenance queue defines", async () => {
    const producer = new FakeQueueProducer<ProposalsMaintenanceQueue>();

    await new ProposalsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name);
    expect(scheduled).toEqual(Object.keys(proposalsMaintenanceQueue.jobs));
  });
});
