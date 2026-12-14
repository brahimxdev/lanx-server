import { Public } from "@nestjs/authentication";
import { Controller, Get, Header, UseFilters } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { HealthCheck, HealthCheckService } from "@nestjs/terminus";
import { SkipThrottle } from "@nestjs/throttler";
import { HealthCheckFilter } from "./health-check.filter.js";
import { HealthIndicators } from "./health.indicators.js";

// Outside the /api/<version> prefix, for probes and load balancers.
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

  // No dependency checks: restarting the process fixes none of them.
  @Get("live")
  @Header("Cache-Control", "no-cache, no-store, must-revalidate")
  live() {
    return { status: "ok" };
  }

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
