import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { projectsMaintenanceQueue, type ProjectsMaintenanceQueue } from "../projects.queue.js";
import { ProjectsMaintenanceScheduler } from "../projects.scheduler.js";

describe("ProjectsMaintenanceScheduler", () => {
  it("upserts the reconcile scheduler at twenty past every hour, UTC", async () => {
    const producer = new FakeQueueProducer<ProjectsMaintenanceQueue>();

    await new ProjectsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "projects-reconcile-contracts": {
        repeat: { pattern: "20 * * * *", tz: "UTC" },
        job: { name: "reconcile-contracts", data: {} },
      },
    });
  });

  it("leaves exactly one scheduler after a restart and a second worker", async () => {
    const producer = new FakeQueueProducer<ProjectsMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new ProjectsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(producer.schedulers.size).toBe(1);
  });

  it("schedules every job the maintenance queue defines", async () => {
    const producer = new FakeQueueProducer<ProjectsMaintenanceQueue>();

    await new ProjectsMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();

    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name);
    expect(scheduled).toEqual(Object.keys(projectsMaintenanceQueue.jobs));
  });
});
