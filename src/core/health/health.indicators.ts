import { Inject, Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { HealthIndicatorService } from "@nestjs/terminus";
import { sql } from "drizzle-orm";
import type { Database } from "@/core/database/database.types.js";
import { PROBE_TIMEOUT_MS, type RedisProbe } from "./redis-probe.js";

export const CACHE_REDIS_PROBE = Symbol("CACHE_REDIS_PROBE");
export const JOBS_REDIS_PROBE = Symbol("JOBS_REDIS_PROBE");

// Only Postgres makes the api not ready. Redis outages report degraded (200): cache and throttler fail open, the outbox holds events.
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
