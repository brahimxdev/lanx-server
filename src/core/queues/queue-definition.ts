import type { DefaultJobOptions } from "bullmq";
import type { z } from "zod";

export type JobSchemas = Record<string, z.ZodType>;

export interface QueueDefinition<
  TName extends string = string,
  TJobs extends JobSchemas = JobSchemas,
> {
  readonly name: TName;
  readonly jobs: TJobs;
  readonly timeoutMs?: number;
  readonly defaultJobOptions?: DefaultJobOptions;
}

export const defineQueue = <const TName extends string, const TJobs extends JobSchemas>(
  definition: QueueDefinition<TName, TJobs>,
): QueueDefinition<TName, TJobs> => definition;

export type JobName<Q extends QueueDefinition> = Extract<keyof Q["jobs"], string>;

export type JobInput<Q extends QueueDefinition, N extends JobName<Q>> = z.input<Q["jobs"][N]>;

export type JobData<Q extends QueueDefinition, N extends JobName<Q>> = z.output<Q["jobs"][N]>;
