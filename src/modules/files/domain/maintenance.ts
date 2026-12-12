const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How many rows a maintenance job loads and handles at a time. */
export const MAINTENANCE_BATCH_SIZE = 500;

/** A `processing` row untouched this long has lost its job (worker crash, failed enqueue). */
export const STUCK_PROCESSING_MS = 30 * MINUTE_MS;

/** A `ready` file no record has claimed in this long never will be. */
export const ORPHAN_AFTER_MS = DAY_MS;

/** The undo window: a deleted file's objects are kept this long, then removed for good. */
export const PURGE_AFTER_MS = 7 * DAY_MS;

/** A re-enqueued upload completed this long ago has been reconciled before. */
const REPEATED_RECONCILE_MS = HOUR_MS;

/** The instant `ms` before `now`: rows older than it are selected. */
export const cutoffBefore = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

/**
 * Whether a stuck upload was most likely re-enqueued by an earlier reconcile run already. Judged
 * from `completed_at` alone, so the job needs no memory of its past runs.
 */
export const isRepeatedlyReconciled = (completedAt: Date | null, now: Date): boolean =>
  completedAt !== null && now.getTime() - completedAt.getTime() > REPEATED_RECONCILE_MS;
