import type { Job } from "bullmq";

export class JobAlreadyFailedError extends Error {
  constructor(readonly job: Job) {
    super(`Job "${job.id}" already exists and has failed; retry it or use a new idempotency key`);
    this.name = "JobAlreadyFailedError";
  }
}
