import type {
  BulkJob,
  EnqueueOptions,
  JobInput,
  JobName,
  QueueDefinition,
  QueueProducer,
  ScheduleRepeat,
} from "@/core/queues/index.js";

export interface FakeJob {
  name: string;
  data: unknown;
}

export interface FakeScheduler {
  repeat: ScheduleRepeat;
  job: FakeJob;
}

/**
 * Stands in for BullMQ behind `QueueProducer`: a job id already added is never added twice, and
 * a scheduler id is upserted, as the real queue does.
 */
export class FakeQueueProducer<Q extends QueueDefinition> {
  readonly jobs = new Map<string, FakeJob>();
  readonly schedulers = new Map<string, FakeScheduler>();
  /** While set, every enqueue throws it: e.g. `QueueUnavailableError`, for a Redis outage. */
  failWith: Error | undefined;

  async enqueue<N extends JobName<Q>>(
    name: N,
    data: JobInput<Q, N>,
    { idempotencyKey }: EnqueueOptions,
  ): Promise<void> {
    if (this.failWith) throw this.failWith;
    const jobId = `${name}-${idempotencyKey}`;
    if (!this.jobs.has(jobId)) this.jobs.set(jobId, { name, data });
  }

  async enqueueBulk(jobs: readonly BulkJob<Q>[]): Promise<void> {
    for (const { name, data, options } of jobs) await this.enqueue(name, data, options);
  }

  /** The jobs enqueued under `name`, oldest first. */
  jobsNamed(name: JobName<Q>): FakeJob[] {
    return [...this.jobs.values()].filter((job) => job.name === name);
  }

  async schedule<N extends JobName<Q>>(
    schedulerId: string,
    repeat: ScheduleRepeat,
    job: { name: N; data: JobInput<Q, N> },
  ): Promise<void> {
    this.schedulers.set(schedulerId, { repeat, job });
  }

  /** The fake typed as the real producer, for constructors and providers. */
  asProducer(): QueueProducer<Q> {
    return this as unknown as QueueProducer<Q>;
  }
}
