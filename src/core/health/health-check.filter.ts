import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  ServiceUnavailableException,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";

/**
 * A failed readiness check answers 503 with Terminus' own body (`status`, `info`, `error`,
 * `details`), not problem+json: probes and load balancers read that format. Scoped to the
 * health controller, it runs instead of the global `AppExceptionFilter`.
 */
@Catch(ServiceUnavailableException)
export class HealthCheckFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: ServiceUnavailableException, host: ArgumentsHost) {
    const { httpAdapter } = this.adapterHost;
    const res: unknown = host.switchToHttp().getResponse();
    httpAdapter.setHeader(res, "Cache-Control", "no-store");
    httpAdapter.reply(res, exception.getResponse(), exception.getStatus());
  }
}
