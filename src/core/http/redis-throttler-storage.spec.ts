import { Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RedisThrottlerStorage } from "./redis-throttler-storage.js";

const OPTIONS = { keyPrefix: "lanx:throttle:", warnIntervalMs: 60_000 };

/** A stand-in for the ioredis client: the script command is a mock. */
const fakeClient = (command: (...args: unknown[]) => Promise<unknown>) => {
  const client = {
    defineCommand: vi.fn(),
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn().mockResolvedValue("OK"),
    disconnect: vi.fn(),
    lanxThrottleIncrement: vi.fn(command),
  };
  return client;
};

const storageFor = (client: ReturnType<typeof fakeClient>) =>
  new RedisThrottlerStorage(client as unknown as Redis, OPTIONS);

describe("RedisThrottlerStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("keys", () => {
    it("hashes the tracker key under the set's prefix, so emails never reach Redis", async () => {
      const client = fakeClient(async () => [1, 900_000, 0, 0]);
      const storage = storageFor(client);

      await storage.increment("a@b.co|203.0.113.7", 900_000, 5, 900_000, "account");

      const [hitsKey, blockKey] = client.lanxThrottleIncrement.mock.calls[0] as string[];
      expect(hitsKey).toMatch(/^lanx:throttle:account:[0-9a-f]{64}$/);
      expect(hitsKey).not.toContain("a@b.co");
      expect(blockKey).toBe(`${hitsKey}:blocked`);
    });

    it("is stable per key and differs between keys and sets", () => {
      const storage = storageFor(fakeClient(async () => []));
      expect(storage.keyFor("k", "default")).toBe(storage.keyFor("k", "default"));
      expect(storage.keyFor("k", "default")).not.toBe(storage.keyFor("k2", "default"));
      expect(storage.keyFor("k", "default")).not.toBe(storage.keyFor("k", "user"));
    });
  });

  it("passes ttl, limit and block in ms, and returns times in whole seconds", async () => {
    const client = fakeClient(async () => [6, 1_200, 1, 59_001]);
    const storage = storageFor(client);

    const record = await storage.increment("k", 60_000, 5, 60_000, "default");

    expect(client.lanxThrottleIncrement.mock.calls[0]?.slice(2)).toEqual([60_000, 5, 60_000]);
    expect(record).toEqual({
      totalHits: 6,
      timeToExpire: 2,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  describe("fail open", () => {
    it("lets the request through and warns once per interval when Redis rejects", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const client = fakeClient(async () => {
        throw new Error("Connection is closed.");
      });
      const storage = storageFor(client);

      const first = await storage.increment("k", 60_000, 1, 60_000, "default");
      const second = await storage.increment("k", 60_000, 1, 60_000, "default");

      const open = { totalHits: 0, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 };
      expect(first).toEqual(open);
      expect(second).toEqual(open);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain("failing open");
      expect(warn.mock.calls[0]?.[0]).not.toContain("lanx:throttle");
    });

    it("folds client error events into the same throttled warning", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
      const client = fakeClient(async () => {
        throw new Error("Command timed out");
      });
      const storage = storageFor(client);
      const onError = client.on.mock.calls.find(([event]) => event === "error")?.[1] as (
        err: unknown,
      ) => void;

      onError(new Error("connect ECONNREFUSED"));
      await storage.increment("k", 60_000, 1, 60_000, "default");

      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  it("connects at boot, and doesn't throw when Redis is down", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const client = fakeClient(async () => []);
    client.connect.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

    await expect(storageFor(client).connect()).resolves.toBeUndefined();

    expect(client.connect).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("closes the client on shutdown, disconnecting if quit fails", async () => {
    const client = fakeClient(async () => []);
    client.quit.mockRejectedValueOnce(new Error("closed"));

    await storageFor(client).onApplicationShutdown();

    expect(client.quit).toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalled();
  });
});
