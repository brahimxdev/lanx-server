import { type Job, UnrecoverableError } from "bullmq";
import { z } from "zod";
import type { CompletedJobs } from "./completed-jobs.js";
import { defineQueue } from "./queue-definition.js";
import { type JobHandlers, QueueProcessor } from "./queue-processor.js";

const testQueue = defineQueue({
  name: "test",
  jobs: {
    greet: z.object({ name: z.string(), at: z.coerce.date() }),
  },
});

class PermanentError extends Error {}

class TestProcessor extends QueueProcessor<typeof testQueue> {
  readonly greet = vi.fn().mockResolvedValue("done");
  protected readonly definition = testQueue;
  protected readonly handlers: JobHandlers<typeof testQueue> = {
    greet: (data, context) => this.greet(data, context),
  };

  protected override isPermanent(error: unknown): boolean {
    return error instanceof PermanentError;
  }
}

const setup = () => {
  const completedJobs = {
    has: vi.fn().mockResolvedValue(false),
    mark: vi.fn().mockResolvedValue(undefined),
  };
  const processor = new TestProcessor();
  Object.assign(processor, { completedJobs: completedJobs as unknown as CompletedJobs });
  return { processor, completedJobs };
};

const job = (name: string, data: unknown) => ({ name, data, id: `${name}-k` }) as unknown as Job;

const at = "2026-01-01T00:00:00.000Z";

describe("QueueProcessor", () => {
  it("runs the job's handler with parsed data and marks the job completed", async () => {
    const { processor, completedJobs } = setup();
    const greetJob = job("greet", { name: "Ada", at });

    await expect(processor.process(greetJob)).resolves.toBe("done");
    expect(processor.greet).toHaveBeenCalledWith(
      { name: "Ada", at: new Date(at) },
      { job: greetJob, signal: expect.any(AbortSignal) },
    );
    expect(completedJobs.mark).toHaveBeenCalledWith("test", "greet-k");
  });

  it("skips a job that already completed", async () => {
    const { processor, completedJobs } = setup();
    completedJobs.has.mockResolvedValue(true);

    await expect(processor.process(job("greet", { name: "Ada", at }))).resolves.toBeUndefined();
    expect(processor.greet).not.toHaveBeenCalled();
    expect(completedJobs.mark).not.toHaveBeenCalled();
  });

  it("does not mark a failed job, so its retry runs", async () => {
    const { processor, completedJobs } = setup();
    processor.greet.mockRejectedValue(new Error("SMTP down"));

    await expect(processor.process(job("greet", { name: "Ada", at }))).rejects.toThrow("SMTP down");
    expect(completedJobs.mark).not.toHaveBeenCalled();
  });

  it("turns a permanent handler failure into an UnrecoverableError", async () => {
    const { processor } = setup();
    processor.greet.mockRejectedValue(new PermanentError("mailbox does not exist"));

    await expect(processor.process(job("greet", { name: "Ada", at }))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it("keeps a transient handler failure retryable", async () => {
    const { processor } = setup();
    processor.greet.mockRejectedValue(new Error("503"));

    await expect(processor.process(job("greet", { name: "Ada", at }))).rejects.not.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it("keeps a successful job successful when marking it fails", async () => {
    const { processor, completedJobs } = setup();
    completedJobs.mark.mockRejectedValue(new Error("Connection is closed."));

    await expect(processor.process(job("greet", { name: "Ada", at }))).resolves.toBe("done");
  });

  it("fails an unknown job without retrying", async () => {
    const { processor } = setup();

    await expect(processor.process(job("nope", {}))).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("fails a job whose data no longer matches its schema without retrying", async () => {
    const { processor } = setup();

    await expect(processor.process(job("greet", { name: 1 }))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(processor.greet).not.toHaveBeenCalled();
  });
});
