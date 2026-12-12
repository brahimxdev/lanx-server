import { createHash } from "node:crypto";
import { Logger, type OnApplicationShutdown } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { Redis } from "ioredis";
import { throttledWarn } from "@/core/observability/throttled-log.js";

export interface RedisThrottlerStorageOptions {
  readonly keyPrefix: string;
  readonly warnIntervalMs: number;
}

export interface ThrottleRecord {
  readonly totalHits: number;
  readonly timeToExpire: number;
  readonly isBlocked: boolean;
  readonly timeToBlockExpire: number;
}

const COMMAND = "lanxThrottleIncrement";
const FAIL_OPEN_MESSAGE = "Throttler storage unavailable, failing open";

/**
 * KEYS[1] hit counter, KEYS[2] block marker; ARGV ttl ms, limit, block ms.
 * - While blocked, nothing is counted.
 * - The hit over the limit starts the block; the counter is kept at least as long, and the
 *   first hit after the block starts a new window (as the package's in-memory storage).
 * - A block of 0 lasts until the window ends.
 * Returns { hits, window pttl, blocked 0|1, block pttl }.
 */
const INCREMENT_SCRIPT = `
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local block = tonumber(ARGV[3])

local blockLeft = redis.call('PTTL', KEYS[2])
if blockLeft > 0 then
  local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
  local windowLeft = redis.call('PTTL', KEYS[1])
  if windowLeft < 0 then windowLeft = 0 end
  return { hits, windowLeft, 1, blockLeft }
end

if tonumber(redis.call('GET', KEYS[1]) or '0') > limit then
  redis.call('DEL', KEYS[1])
end

local hits = redis.call('INCR', KEYS[1])
local windowLeft = redis.call('PTTL', KEYS[1])
if hits == 1 or windowLeft < 0 then
  redis.call('PEXPIRE', KEYS[1], ttl)
  windowLeft = ttl
end

if hits > limit then
  if block <= 0 then block = windowLeft end
  redis.call('SET', KEYS[2], '1', 'PX', block)
  if windowLeft < block then redis.call('PEXPIRE', KEYS[1], block) end
  return { hits, windowLeft, 1, block }
end

return { hits, windowLeft, 0, 0 }
`;

type IncrementReply = [hits: number, windowMs: number, blocked: number, blockMs: number];

interface ThrottleCommands {
  [COMMAND](
    hitsKey: string,
    blockKey: string,
    ttlMs: number,
    limit: number,
    blockMs: number,
  ): Promise<IncrementReply>;
}

const toSeconds = (ms: number): number => Math.max(0, Math.ceil(ms / 1000));

/**
 * Throttler counters in the cache Redis, so limits hold across api instances. One atomic Lua
 * script per hit. If Redis is unreachable or slow, the request is let through (fail open)
 * and a warning is logged at most once per interval: availability wins over limits.
 */
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly client: Redis & ThrottleCommands;
  private readonly warn: (message: string, err?: unknown) => void;

  constructor(
    client: Redis,
    private readonly options: RedisThrottlerStorageOptions,
  ) {
    client.defineCommand(COMMAND, { numberOfKeys: 2, lua: INCREMENT_SCRIPT });
    this.client = client as Redis & ThrottleCommands;
    this.warn = throttledWarn(new Logger(RedisThrottlerStorage.name), options.warnIntervalMs);
    client.on("error", (err: unknown) => this.warn(FAIL_OPEN_MESSAGE, err));
  }

  async connect(): Promise<void> {
    try {
      await this.client.connect();
    } catch (err) {
      this.warn(FAIL_OPEN_MESSAGE, err);
    }
  }

  /** `lanx:throttle:<set>:<sha256(key)>`: whatever the key holds (an email), Redis sees a hash. */
  keyFor(key: string, throttlerName: string): string {
    const digest = createHash("sha256").update(key).digest("hex");
    return `${this.options.keyPrefix}${throttlerName}:${digest}`;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottleRecord> {
    const hitsKey = this.keyFor(key, throttlerName);
    try {
      const [hits, windowMs, blocked, blockMs] = await this.client[COMMAND](
        hitsKey,
        `${hitsKey}:blocked`,
        ttl,
        limit,
        blockDuration,
      );
      return {
        totalHits: Number(hits),
        timeToExpire: toSeconds(Number(windowMs)),
        isBlocked: Number(blocked) === 1,
        timeToBlockExpire: toSeconds(Number(blockMs)),
      };
    } catch (err) {
      this.warn(FAIL_OPEN_MESSAGE, err);
      return { totalHits: 0, timeToExpire: toSeconds(ttl), isBlocked: false, timeToBlockExpire: 0 };
    }
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
