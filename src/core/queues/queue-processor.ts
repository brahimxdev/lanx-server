import { Inject, Logger } from "@nestjs/common";
import { OnWorkerEvent, WorkerHost } from "@nestjs/bullmq";
import { type Job, UnrecoverableError } from "bullmq";
import { z } from "zod";
import { throttledWarn } from "@/core/observability/throttled-log.js";
import { CompletedJobs } from "./completed-jobs.js";
import type { JobData, JobName, QueueDefinition } from "./queue-definition.js";
import { DEFAULT_JOB_TIMEOUT_MS, QUEUE_ERROR_LOG_INTERVAL_MS } from "./queue-default-options.js";

export interface JobContext {
  readonly job: Job;
  readonly signal: AbortSignal;
}

export type JobHandlers<Q extends QueueDefinition> = {
  [N in JobName<Q>]: (data: JobData<Q, N>, context: JobContext) => Promise<unknown>;
};

type AnyHandler = (data: unknown, context: JobContext) => Promise<unknown>;

export abstract class QueueProcessor<Q extends QueueDefinition> extends WorkerHost {
  protected readonly logger = new Logger(this.constructor.name);
  private readonly warnWorkerError = throttledWarn(this.logger, QUEUE_ERROR_LOG_INTERVAL_MS);

  @Inject(CompletedJobs)
  private readonly completedJobs: CompletedJobs;

  protected abstract readonly definition: Q;
  protected abstract readonly handlers: JobHandlers<Q>;

  async process(job: Job): Promise<unknown> {
    const { handler, data } = this.resolve(job);
    const queue = this.definition.name;

    if (job.id && (await this.completedJobs.has(queue, job.id))) {
      this.logger.log(`Job ${this.label(job)} already completed, skipping`);
      return undefined;
    }

    const result = await this.run(handler, data, job);

    if (job.id) {
      await this.completedJobs
        .mark(queue, job.id)
        .catch((err: unknown) =>
          this.logger.warn(`Could not mark job ${this.label(job)} as completed: ${String(err)}`),
        );
    }
    return result;
  }

  protected isPermanent(_error: unknown): boolean {
    return false;
  }

  private async run(handler: AnyHandler, data: unknown, job: Job): Promise<unknown> {
    const signal = AbortSignal.timeout(this.definition.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS);
    try {
      return await handler(data, { job, signal });
    } catch (err) {
      if (!this.isPermanent(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new UnrecoverableError(`Permanent failure: ${message}`);
    }
  }

  @OnWorkerEvent("failed")
  protected onFailed(job: Job | undefined, error: Error): void {
    const final =
      !job || error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);

    if (final) {
      this.logger.error(`Job ${this.label(job)} failed permanently: ${error.message}`, error.stack);
    } else {
      this.logger.warn(
        `Job ${this.label(job)} failed (attempt ${job.attemptsMade}), retrying: ${error.message}`,
      );
    }
  }

  @OnWorkerEvent("error")
  protected onError(error: Error): void {
    this.warnWorkerError("Worker error", error);
  }

  private resolve(job: Job): { handler: AnyHandler; data: unknown } {
    const name = job.name as JobName<Q>;
    const schema = this.definition.jobs[name];
    const handler = this.handlers[name] as AnyHandler | undefined;
    if (!schema || !handler) {
      throw new UnrecoverableError(`Unknown job "${job.name}" on queue "${this.definition.name}"`);
    }

    const parsed = schema.safeParse(job.data);
    if (!parsed.success) {
      throw new UnrecoverableError(
        `Invalid data for job "${job.name}": ${z.prettifyError(parsed.error)}`,
      );
    }
    return { handler, data: parsed.data };
  }

  private label(job: Job | undefined): string {
    return `${this.definition.name}:${job?.name ?? "unknown"}#${job?.id ?? "?"}`;
  }
}
