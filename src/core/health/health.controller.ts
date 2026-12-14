import { Public } from "@nestjs/authentication";
import { Controller, Get, Header, UseFilters } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { HealthCheck, HealthCheckService } from "@nestjs/terminus";
import { SkipThrottle } from "@nestjs/throttler";
import { HealthCheckFilter } from "./health-check.filter.js";
import { HealthIndicators } from "./health.indicators.js";

/** Served outside the `/api/<version>` prefix (`main.ts`), for probes and load balancers. */
export const HEALTH_ROUTES = ["health/live", "health/ready"];

@Public()
@SkipThrottle({ default: true, account: true, user: true })
@ApiExcludeController()
@UseFilters(HealthCheckFilter)
@Controller("health")
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly checks: HealthIndicators,
  ) {}

  /** Liveness: the process answers. No dependency, since restarting it fixes none of them. */
  @Get("live")
  @Header("Cache-Control", "no-cache, no-store, must-revalidate")
  live() {
    return { status: "ok" };
  }

  /** Readiness: 503 when Postgres is down or the api is draining after SIGTERM. */
  @Get("ready")
  @HealthCheck({ swaggerDocumentation: false })
  ready() {
    return this.health.check([
      () => this.checks.database(),
      () => this.checks.cache(),
      () => this.checks.jobs(),
    ]);
  }
}
