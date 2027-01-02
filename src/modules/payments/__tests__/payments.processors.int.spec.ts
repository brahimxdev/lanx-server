import { Logger } from "@nestjs/common";
import { type Job, UnrecoverableError } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompletedJobs } from "@/core/queues/completed-jobs.js";
import { WEBHOOK_EVENT_TYPES } from "../domain/webhook-event.js";
import { PaymentsSyncProcessor } from "../payments.processors.js";

const EVENT = {
  eventId: "evt_1",
  type: "collection.succeeded",
  accountId: "acct_1",
  objectId: "ch_1",
};

describe("PaymentsSyncProcessor", () => {
  afterEach(() => vi.restoreAllMocks());

  const process = (data: unknown) => {
    const processor = new PaymentsSyncProcessor();
    const completedJobs = { has: vi.fn().mockResolvedValue(false), mark: vi.fn() };
    completedJobs.mark.mockResolvedValue(undefined);
    Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });
    const job = { id: "process-webhook-event-evt_1", name: "process-webhook-event", data };
    return processor.process(job as unknown as Job);
  };

  it.each(WEBHOOK_EVENT_TYPES)("logs %s and completes", async (type) => {
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);

    await expect(process({ ...EVENT, type })).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledExactlyOnceWith("Received webhook event", { ...EVENT, type });
  });

  it.each([{ ...EVENT, type: "payout.paid" }, { ...EVENT, objectId: "" }, {}])(
    "fails permanently on %j",
    async (data) => {
      await expect(process(data)).rejects.toBeInstanceOf(UnrecoverableError);
    },
  );
});
