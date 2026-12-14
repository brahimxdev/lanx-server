import { Logger } from "@nestjs/common";
import { JOB_TRACE_OPTION_KEY } from "@nestjs/observe";
import type { Job, JobsOptions, Queue, RepeatOptions } from "bullmq";
import { throttledWarn } from "@/core/observability/throttled-log.js";
import { isConnectionError } from "./connection-errors.js";
import { JobAlreadyFailedError } from "./job-already-failed-error.js";
import type { JobInput, JobName, QueueDefinition } from "./queue-definition.js";
import { QUEUE_ERROR_LOG_INTERVAL_MS, QUEUE_READY_TIMEOUT_MS } from "./queue-default-options.js";
import { QueueUnavailableError } from "./queue-unavailable-error.js";

const IDEMPOTENCY_KEY = /^[\w.@-]{1,200}$/;

export interface EnqueueOptions extends Omit<JobsOptions, "jobId"> {
  readonly idempotencyKey: string;
  /**
   * The NestJS Observe trace the job joins. Not needed inside a request or a job: Observe
   * stamps the current trace itself. Pass it where the trace arrived some other way, such as
   * an outbox handler continuing the event's `traceId` header.
   */
  readonly traceId?: string | undefined;
}

export type ScheduleRepeat = Omit<RepeatOptions, "key">;

export type BulkJob<Q extends QueueDefinition> = {
  [N in JobName<Q>]: { name: N; data: JobInput<Q, N>; options: EnqueueOptions };
}[JobName<Q>];

export class QueueProducer<Q extends QueueDefinition> {
  private readonly logger: Logger;

  constructor(
    private readonly definition: Q,
    private readonly queue: Queue,
  ) {
    this.logger = new Logger(`QueueProducer:${definition.name}`);
    const warn = throttledWarn(this.logger, QUEUE_ERROR_LOG_INTERVAL_MS);
    queue.on("error", (err) => warn("Queue error", err));
  }

  enqueue<N extends JobName<Q>>(
    name: N,
    data: JobInput<Q, N>,
    options: EnqueueOptions,
  ): Promise<Job> {
    const job = this.prepare(name, data, options);
    return this.guard(async () =>
      this.rejectFailed(await this.queue.add(job.name, job.data, job.opts)),
    );
  }

  enqueueBulk(jobs: readonly BulkJob<Q>[]): Promise<Job[]> {
    if (jobs.length === 0) return Promise.resolve([]);
    const prepared = jobs.map(({ name, data, options }) => this.prepare(name, data, options));
    return this.guard(async () => {
      const added = await this.queue.addBulk(prepared);
      return Promise.all(added.map((job) => this.rejectFailed(job)));
    });
  }

  /** Creates or updates a repeating job. Safe to call on every boot: the scheduler id is the identity. */
  schedule<N extends JobName<Q>>(
    schedulerId: string,
    repeat: ScheduleRepeat,
    job: { name: N; data: JobInput<Q, N> },
  ): Promise<Job> {
    const data = this.parse(job.name, job.data);
    return this.guard(() =>
      this.queue.upsertJobScheduler(schedulerId, repeat, { name: job.name, data }),
    );
  }

  private async rejectFailed(job: Job): Promise<Job> {
    if ((await job.getState()) === "failed") throw new JobAlreadyFailedError(job);
    return job;
  }

  private parse(name: JobName<Q>, data: unknown): unknown {
    const schema = this.definition.jobs[name];
    if (!schema) throw new Error(`Job "${name}" is not defined on queue "${this.definition.name}"`);
    return schema.parse(data);
  }

  private prepare(
    name: JobName<Q>,
    data: unknown,
    { idempotencyKey, traceId, ...opts }: EnqueueOptions,
  ) {
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new Error(
        `Invalid idempotencyKey "${idempotencyKey}": use letters, digits, ".", "@", "_" or "-"`,
      );
    }

    return {
      name,
      data: this.parse(name, data),
      opts: {
        ...opts,
        jobId: `${name}-${idempotencyKey}`,
        ...(traceId === undefined ? {} : { [JOB_TRACE_OPTION_KEY]: traceId }),
      } as JobsOptions,
    };
  }

  private async guard<T>(operation: () => Promise<T>): Promise<T> {
    const timedOut = new Error(`Enqueue timed out after ${QUEUE_READY_TIMEOUT_MS}ms`);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(timedOut), QUEUE_READY_TIMEOUT_MS);
    });

    try {
      return await Promise.race([operation(), timeout]);
    } catch (err) {
      if (err === timedOut || isConnectionError(err)) {
        throw new QueueUnavailableError(this.definition.name, { cause: err });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
