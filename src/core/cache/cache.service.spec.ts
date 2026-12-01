import { EventEmitter } from "node:events";
import type { Cache } from "@nestjs/cache-manager";
import { z } from "zod";
import type { RedisConfig } from "@/config/index.js";
import { CacheService } from "./cache.service.js";

const options = {
  defaultTtlMs: 60_000,
  operationTimeoutMs: 50,
  breakerCooldownMs: 5_000,
} as unknown as RedisConfig["cache"];

const setup = () => {
  const store = new EventEmitter();
  const cache = {
    get: vi.fn().mockResolvedValue(undefined),
    set: vi.fn().mockResolvedValue(undefined),
    mdel: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn().mockResolvedValue(undefined),
    stores: [store],
  };
  const service = new CacheService(cache as unknown as Cache, { cache: options } as RedisConfig);
  return { service, cache, store };
};

const schema = z.object({ id: z.number(), at: z.coerce.date() });

describe("CacheService", () => {
  afterEach(() => vi.useRealTimers());

  it("returns a cached value parsed through its schema", async () => {
    const { service, cache } = setup();
    cache.get.mockResolvedValue({ id: 1, at: "2026-01-01T00:00:00.000Z" });

    const value = await service.get("k", { schema });

    expect(value).toEqual({ id: 1, at: new Date("2026-01-01T00:00:00.000Z") });
  });

  it("treats a value that no longer matches the schema as a miss and deletes it", async () => {
    const { service, cache } = setup();
    cache.get.mockResolvedValue({ id: "old-shape" });

    expect(await service.get("k", { schema })).toBeUndefined();
    expect(cache.mdel).toHaveBeenCalledWith(["k"]);
  });

  it("writes with the default TTL unless one is given", async () => {
    const { service, cache } = setup();

    await service.set("a", 1);
    await service.set("b", 2, { ttlMs: 10 });

    expect(cache.set).toHaveBeenNthCalledWith(1, "a", 1, 60_000);
    expect(cache.set).toHaveBeenNthCalledWith(2, "b", 2, 10);
  });

  describe("getOrSet", () => {
    it("loads once for concurrent misses and caches the result", async () => {
      const { service, cache } = setup();
      const load = vi.fn().mockResolvedValue({ id: 1, at: new Date() });

      const [a, b] = await Promise.all([
        service.getOrSet("k", load, { schema }),
        service.getOrSet("k", load, { schema }),
      ]);

      expect(load).toHaveBeenCalledTimes(1);
      expect(a).toBe(b);
      expect(cache.set).toHaveBeenCalledWith("k", a, 60_000);
    });

    it("does not cache 'not found'", async () => {
      const { service, cache } = setup();

      expect(await service.getOrSet("k", async () => undefined, { schema })).toBeUndefined();
      expect(cache.set).not.toHaveBeenCalled();
    });

    it("propagates a failing load and lets the next call retry", async () => {
      const { service } = setup();
      const load = vi
        .fn()
        .mockRejectedValueOnce(new Error("db down"))
        .mockResolvedValueOnce({ id: 1, at: new Date() });

      await expect(service.getOrSet("k", load, { schema })).rejects.toThrow("db down");
      await expect(service.getOrSet("k", load, { schema })).resolves.toMatchObject({ id: 1 });
    });
  });

  describe("when Redis misbehaves", () => {
    it("treats a timeout as a miss and skips Redis until the cooldown ends", async () => {
      vi.useFakeTimers();
      const { service, cache } = setup();
      cache.get.mockReturnValueOnce(new Promise(() => {}));

      const pending = service.get("k", { schema });
      await vi.advanceTimersByTimeAsync(options.operationTimeoutMs);
      expect(await pending).toBeUndefined();

      await service.get("k", { schema });
      expect(cache.get).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(options.breakerCooldownMs);
      await service.get("k", { schema });
      expect(cache.get).toHaveBeenCalledTimes(2);
    });

    it("counts a store error event as a failure, since Keyv resolves instead of rejecting", async () => {
      const { service, cache, store } = setup();
      cache.mdel.mockImplementationOnce(async () => {
        store.emit("error", new Error("ECONNRESET"));
        return false;
      });

      await service.del("k");
      await service.get("k", { schema });

      expect(cache.get).not.toHaveBeenCalled();
    });

    it("never throws to the caller", async () => {
      const { service, cache } = setup();
      cache.set.mockRejectedValue(new Error("boom"));

      await expect(service.set("k", 1)).resolves.toBeUndefined();
    });
  });

  it("closes the Redis connection on shutdown", async () => {
    const { service, cache } = setup();
    await service.onApplicationShutdown();
    expect(cache.disconnect).toHaveBeenCalled();
  });
});
