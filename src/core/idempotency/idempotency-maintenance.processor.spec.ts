import { describe, expect, it, vi } from "vitest";
import type { DrizzleIdempotencyStore } from "./drizzle-idempotency.store.js";
import {
  IdempotencyMaintenanceProcessor,
  PRUNE_BATCH_SIZE,
} from "./idempotency-maintenance.processor.js";

const processorWith = (batches: number[]) => {
  const prune = vi.fn(async () => batches.shift() ?? 0);
  const store = { prune } as unknown as DrizzleIdempotencyStore;
  return { processor: new IdempotencyMaintenanceProcessor(store), prune };
};

describe("IdempotencyMaintenanceProcessor.prune", () => {
  it("prunes in batches of 500 until a batch deletes nothing", async () => {
    const { processor, prune } = processorWith([500, 500, 7, 0]);

    await expect(processor.prune()).resolves.toEqual({ deleted: 1007 });

    expect(prune).toHaveBeenCalledTimes(4);
    for (const call of prune.mock.calls) expect(call).toEqual([PRUNE_BATCH_SIZE]);
    expect(PRUNE_BATCH_SIZE).toBe(500);
  });

  it("stops after one call when nothing is expired", async () => {
    const { processor, prune } = processorWith([0]);

    await expect(processor.prune()).resolves.toEqual({ deleted: 0 });
    expect(prune).toHaveBeenCalledTimes(1);
  });
});
