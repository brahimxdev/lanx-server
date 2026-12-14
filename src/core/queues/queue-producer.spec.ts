import type { Queue } from "bullmq";
import { z, ZodError } from "zod";
import { JobAlreadyFailedError } from "./job-already-failed-error.js";
import { defineQueue } from "./queue-definition.js";
import { QUEUE_READY_TIMEOUT_MS } from "./queue-default-options.js";
import { QueueProducer } from "./queue-producer.js";
import { QueueUnavailableError } from "./queue-unavailable-error.js";

const testQueue = defineQueue({
  name: "test",
  jobs: {
    greet: z.object({ name: z.string(), at: z.coerce.date() }),
  },
});

const fakeJob = (state = "waiting") => ({ id: "1", getState: vi.fn().mockResolvedValue(state) });

const setup = () => {
  const queue = {
    add: vi.fn().mockResolvedValue(fakeJob()),
    addBulk: vi.fn().mockResolvedValue([fakeJob()]),
    upsertJobScheduler: vi.fn().mockResolvedValue(fakeJob("delayed")),
    on: vi.fn(),
  };
  const producer = new QueueProducer(testQueue, queue as unknown as Queue);
  return { producer, queue };
};

const at = "2026-01-01T00:00:00.000Z";

describe("QueueProducer", () => {
  afterEach(() => vi.useRealTimers());

  it("adds a parsed job whose id is derived from the job name and idempotency key", async () => {
    const { producer, queue } = setup();

    await producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "user-1", delay: 500 });

    expect(queue.add).toHaveBeenCalledWith(
      "greet",
      { name: "Ada", at: new Date(at) },
      { delay: 500, jobId: "greet-user-1" },
    );
  });

  it("joins the given NestJS Observe trace through the observeTraceId job option", async () => {
    const { producer, queue } = setup();

    await producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "u", traceId: "t-1" });

    expect(queue.add).toHaveBeenCalledWith("greet", expect.anything(), {
      jobId: "greet-u",
      observeTraceId: "t-1",
    });
  });

  it("leaves observeTraceId to Observe when no trace is given", async () => {
    const { producer, queue } = setup();

    await producer.enqueue(
      "greet",
      { name: "Ada", at },
      { idempotencyKey: "u", traceId: undefined },
    );

    expect(queue.add.mock.calls[0]?.[2]).not.toHaveProperty("observeTraceId");
  });

  it("rejects an invalid payload without touching the queue", () => {
    const { producer, queue } = setup();

    expect(() => producer.enqueue("greet", { name: 1 } as never, { idempotencyKey: "k" })).toThrow(
      ZodError,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each(["", "has:colon", "has space", "x".repeat(201)])(
    "rejects the idempotency key %j",
    (key) => {
      const { producer, queue } = setup();

      expect(() => producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: key })).toThrow(
        /idempotencyKey/,
      );
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it("wraps a connection failure in QueueUnavailableError", async () => {
    const { producer, queue } = setup();
    queue.add.mockRejectedValue(
      new Error("Stream isn't writeable and enableOfflineQueue options is false"),
    );

    await expect(
      producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "k" }),
    ).rejects.toBeInstanceOf(QueueUnavailableError);
  });

  it("rethrows errors that are not about the connection", async () => {
    const { producer, queue } = setup();
    const bug = new Error("The following options cannot be used together: delay, repeat");
    queue.add.mockRejectedValue(bug);

    await expect(
      producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "k" }),
    ).rejects.toBe(bug);
  });

  it("gives up with QueueUnavailableError when Redis does not answer in time", async () => {
    vi.useFakeTimers();
    const { producer, queue } = setup();
    queue.add.mockReturnValue(new Promise(() => undefined));

    const pending = producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "k" });
    const assertion = expect(pending).rejects.toBeInstanceOf(QueueUnavailableError);
    await vi.advanceTimersByTimeAsync(QUEUE_READY_TIMEOUT_MS);

    await assertion;
  });

  it("adds many jobs at once and skips Redis for an empty list", async () => {
    const { producer, queue } = setup();

    await producer.enqueueBulk([]);
    expect(queue.addBulk).not.toHaveBeenCalled();

    await producer.enqueueBulk([
      { name: "greet", data: { name: "Ada", at }, options: { idempotencyKey: "a" } },
    ]);
    expect(queue.addBulk).toHaveBeenCalledWith([
      { name: "greet", data: { name: "Ada", at: new Date(at) }, opts: { jobId: "greet-a" } },
    ]);
  });

  it("refuses to treat a failed job with the same key as a fresh enqueue", async () => {
    const { producer, queue } = setup();
    queue.add.mockResolvedValue(fakeJob("failed"));

    await expect(
      producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "k" }),
    ).rejects.toBeInstanceOf(JobAlreadyFailedError);
  });

  it("returns the existing job when the same key is still queued or completed", async () => {
    const { producer, queue } = setup();
    const existing = fakeJob("completed");
    queue.add.mockResolvedValue(existing);

    await expect(
      producer.enqueue("greet", { name: "Ada", at }, { idempotencyKey: "k" }),
    ).resolves.toBe(existing);
  });

  it("upserts a job scheduler with parsed template data", async () => {
    const { producer, queue } = setup();

    await producer.schedule(
      "nightly",
      { pattern: "0 3 * * *" },
      { name: "greet", data: { name: "Ada", at } },
    );

    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      "nightly",
      { pattern: "0 3 * * *" },
      { name: "greet", data: { name: "Ada", at: new Date(at) } },
    );
  });

  it("rejects invalid scheduler data without touching the queue", () => {
    const { producer, queue } = setup();

    expect(() =>
      producer.schedule("nightly", { every: 1000 }, { name: "greet", data: { name: 1 } as never }),
    ).toThrow(ZodError);
    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
  });

  it("listens for queue errors so they are logged, not thrown", () => {
    const { queue } = setup();

    expect(queue.on).toHaveBeenCalledWith("error", expect.any(Function));
  });
});
