import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { authMaintenanceQueue, type AuthMaintenanceQueue } from "../auth.queue.js";
import { AuthMaintenanceScheduler } from "../auth.scheduler.js";

describe("AuthMaintenanceScheduler", () => {
  it("upserts the prune scheduler at 03:30 UTC", async () => {
    const producer = new FakeQueueProducer<AuthMaintenanceQueue>();

    await new AuthMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "auth-prune-expired": {
        repeat: { pattern: "30 3 * * *", tz: "UTC" },
        job: { name: "prune-expired", data: {} },
      },
    });
  });

  it("leaves exactly one scheduler after a restart and a second worker", async () => {
    const producer = new FakeQueueProducer<AuthMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new AuthMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(producer.schedulers.size).toBe(1);
  });

  it("schedules every job the maintenance queue defines", async () => {
    const producer = new FakeQueueProducer<AuthMaintenanceQueue>();

    await new AuthMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name);
    expect(scheduled).toEqual(Object.keys(authMaintenanceQueue.jobs));
  });
});
