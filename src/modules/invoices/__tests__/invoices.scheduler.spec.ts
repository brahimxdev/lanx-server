import { describe, expect, it } from "vitest";
import { FakeQueueProducer } from "../../../../test/fakes/queue-producer.js";
import { invoicingMaintenanceQueue, type InvoicingMaintenanceQueue } from "../invoices.queue.js";
import { InvoicingMaintenanceScheduler } from "../invoices.scheduler.js";

describe("InvoicingMaintenanceScheduler", () => {
  it("upserts one scheduler per job on invoicing-maintenance, whatever the number of boots", async () => {
    const producer = new FakeQueueProducer<InvoicingMaintenanceQueue>();

    for (let boot = 0; boot < 3; boot++) {
      await new InvoicingMaintenanceScheduler(producer.asProducer()).onApplicationBootstrap();
    }

    expect(invoicingMaintenanceQueue.name).toBe("invoicing-maintenance");
    expect(Object.fromEntries(producer.schedulers)).toEqual({
      "invoicing-draft-due": {
        repeat: { pattern: "10 * * * *", tz: "UTC" },
        job: { name: "draft-due-milestones", data: {} },
      },
      "invoicing-draft-completed": {
        repeat: { pattern: "40 * * * *", tz: "UTC" },
        job: { name: "draft-completed-milestones", data: {} },
      },
      "invoicing-reconcile-pdf": {
        repeat: { pattern: "*/15 * * * *", tz: "UTC" },
        job: { name: "reconcile-pdf", data: {} },
      },
    });
    const scheduled = [...producer.schedulers.values()].map(({ job }) => job.name);
    expect(scheduled).toEqual(Object.keys(invoicingMaintenanceQueue.jobs));
  });
});
