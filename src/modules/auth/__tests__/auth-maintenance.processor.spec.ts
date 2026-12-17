import { describe, expect, it, vi } from "vitest";
import { FakeClock } from "../../../../test/fakes/clock.js";
import { AuthMaintenanceProcessor, PRUNE_BATCH_SIZE } from "../auth-maintenance.processor.js";
import type { AuthPruneCounts, AuthRepository } from "../auth.repository.js";

const COUNTS: AuthPruneCounts = {
  sessions: 1,
  refreshTokens: 2,
  oidcLogins: 3,
  emailTokens: 4,
  userSessions: 5,
  authCodes: 6,
};

describe("AuthMaintenanceProcessor.pruneExpired", () => {
  it("prunes with the clock's time in batches of 500 and returns the counts", async () => {
    const clock = new FakeClock(new Date("2026-12-13T03:30:00.000Z"));
    const pruneExpired = vi.fn(async () => COUNTS);
    const repository = { pruneExpired } as unknown as AuthRepository;

    await expect(new AuthMaintenanceProcessor(repository, clock).pruneExpired()).resolves.toEqual(
      COUNTS,
    );

    expect(pruneExpired).toHaveBeenCalledExactlyOnceWith(
      new Date("2026-12-13T03:30:00.000Z"),
      PRUNE_BATCH_SIZE,
    );
    expect(PRUNE_BATCH_SIZE).toBe(500);
  });
});
