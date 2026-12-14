import { Inject, Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { HealthIndicatorService } from "@nestjs/terminus";
import { sql } from "drizzle-orm";
import type { Database } from "@/core/database/database.types.js";
import { PROBE_TIMEOUT_MS, type RedisProbe } from "./redis-probe.js";

export const CACHE_REDIS_PROBE = Symbol("CACHE_REDIS_PROBE");
export const JOBS_REDIS_PROBE = Symbol("JOBS_REDIS_PROBE");

/**
 * The readiness checks. Only Postgres can make the api not ready: without it no route works.
 * The cache and throttler fail open without the cache Redis, and the outbox holds events while
 * the jobs Redis is away, so a Redis outage reports `degraded` (still 200) instead of taking
 * every instance out of the load balancer at once.
 *
 * Each attempt returns nothing: an attempt's result is copied into the response body.
 */
@Injectable()
export class HealthIndicators {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectDrizzle() private readonly db: Database,
    @Inject(CACHE_REDIS_PROBE) private readonly cacheRedis: RedisProbe,
    @Inject(JOBS_REDIS_PROBE) private readonly jobsRedis: RedisProbe,
  ) {}

  database() {
    return this.indicators
      .check("database")
      .attempt(async () => {
        await this.db.execute(sql`select 1`);
      })
      .withTimeout(PROBE_TIMEOUT_MS);
  }

  cache() {
    return this.indicators
      .check("cache")
      .attempt(() => this.cacheRedis.ping())
      .withTimeout(PROBE_TIMEOUT_MS)
      .degradedOnFailure();
  }

  jobs() {
    return this.indicators
      .check("jobs")
      .attempt(() => this.jobsRedis.ping())
      .withTimeout(PROBE_TIMEOUT_MS)
      .degradedOnFailure();
  }
}
