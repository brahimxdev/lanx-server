import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { CACHE_MANAGER, type Cache } from "@nestjs/cache-manager";
import type { z } from "zod";
import { redisConfig, type RedisConfig } from "@/config/index.js";
import { throttledWarn } from "@/core/observability/throttled-log.js";

export interface CacheReadOptions<T> {
  schema: z.ZodType<T>;
}

export interface CacheWriteOptions {
  ttlMs?: number;
}

@Injectable()
export class CacheService implements OnApplicationShutdown {
  private readonly logger = new Logger(CacheService.name);
  private readonly logFailure: (message: string, err?: unknown) => void;
  private readonly options: RedisConfig["cache"];

  private unavailableUntil = 0;

  private lastStoreErrorAt = Number.NEGATIVE_INFINITY;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Inject(redisConfig.KEY) redis: RedisConfig,
  ) {
    this.options = redis.cache;
    this.logFailure = throttledWarn(this.logger, this.options.breakerCooldownMs);

    for (const store of cache.stores) {
      store.on("error", () => {
        this.lastStoreErrorAt = Date.now();
        this.trip();
      });
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.cache.disconnect().catch(() => undefined);
  }

  async get<T>(key: string, { schema }: CacheReadOptions<T>): Promise<T | undefined> {
    const raw = await this.run("get", key, () => this.cache.get<unknown>(key));
    if (raw === undefined || raw === null) return undefined;

    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn(`Discarding cached "${key}": it no longer matches its schema`);
      void this.del(key);
      return undefined;
    }
    return parsed.data;
  }

  async set<T>(key: string, value: T, { ttlMs }: CacheWriteOptions = {}): Promise<void> {
    await this.run("set", key, () =>
      this.cache.set(key, value, ttlMs ?? this.options.defaultTtlMs),
    );
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.run("del", keys.join(", "), () => this.cache.mdel(keys));
  }

  async getOrSet<T>(
    key: string,
    load: () => Promise<T | undefined>,
    options: CacheReadOptions<T> & CacheWriteOptions,
  ): Promise<T | undefined> {
    const cached = await this.get(key, options);
    if (cached !== undefined) return cached;

    const pending = this.inFlight.get(key) as Promise<T | undefined> | undefined;
    if (pending) return pending;

    const loading = (async () => {
      const value = await load();
      if (value !== undefined && value !== null) {
        void this.set(key, value, options);
      }
      return value;
    })().finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, loading);
    return loading;
  }

  private async run<R>(op: string, key: string, call: () => Promise<R>): Promise<R | undefined> {
    if (Date.now() < this.unavailableUntil) {
      if (op === "del") this.logger.warn(`Cache unavailable, invalidation of "${key}" skipped`);
      return undefined;
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${op} timed out after ${this.options.operationTimeoutMs}ms`)),
        this.options.operationTimeoutMs,
      );
    });

    const startedAt = Date.now();
    try {
      const result = await Promise.race([call(), timeout]);
      if (this.lastStoreErrorAt >= startedAt) {
        if (op === "del") this.logger.warn(`Cache error, invalidation of "${key}" skipped`);
        return undefined;
      }
      return result;
    } catch (err) {
      this.trip();
      this.logFailure(
        `Cache ${op} "${key}" failed, bypassing Redis for ${this.options.breakerCooldownMs}ms`,
        err,
      );
      if (op === "del") this.logger.warn(`Invalidation of "${key}" skipped`);
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private trip(): void {
    this.unavailableUntil = Date.now() + this.options.breakerCooldownMs;
  }
}
