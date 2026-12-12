import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { filesMaintenanceQueue, type FilesMaintenanceQueue } from "../files.queue.js";
import { FilesMaintenanceScheduler } from "../files.scheduler.js";

describe("FilesMaintenanceScheduler", () => {
  it("upserts the four maintenance schedulers in UTC", async () => {
    const producer = new FakeQueueProducer<FilesMaintenanceQueue>();

    await new FilesMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "files-reconcile-processing": {
        repeat: { pattern: "*/15 * * * *", tz: "UTC" },
        job: { name: "reconcile-processing", data: {} },
      },
      "files-expire-pending": {
        repeat: { pattern: "0 * * * *", tz: "UTC" },
        job: { name: "expire-pending", data: {} },
      },
      "files-cleanup-orphans": {
        repeat: { pattern: "0 2 * * *", tz: "UTC" },
        job: { name: "cleanup-orphans", data: {} },
      },
      "files-purge-deleted": {
        repeat: { pattern: "0 3 * * *", tz: "UTC" },
        job: { name: "purge-deleted", data: {} },
      },
    });
  });

  it("leaves exactly four schedulers after a restart and a second worker", async () => {
    const producer = new FakeQueueProducer<FilesMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new FilesMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(producer.schedulers.size).toBe(4);
  });

  it("schedules every job the maintenance queue defines", async () => {
    const producer = new FakeQueueProducer<FilesMaintenanceQueue>();

    await new FilesMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name).sort();
    expect(scheduled).toEqual(Object.keys(filesMaintenanceQueue.jobs).sort());
  });
});
