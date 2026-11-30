import { type ArgumentsHost, Catch, type ExceptionFilter, Logger } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type ProblemDetails, toProblem } from "./problem.js";
import { assignRequestId } from "./request-id.js";


@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AppExceptionFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== "http") throw exception;

    const { httpAdapter } = this.adapterHost;
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<IncomingMessage>();
    const res = ctx.getResponse<ServerResponse>();

    const { problem, log } = toProblem(exception);
    const requestId = assignRequestId(req, res);

    if (log) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`${err.message} (requestId=${requestId})`, err.stack);
    }

    // The response is already streaming (e.g. a failed sendFile): nothing left to shape.
    if (httpAdapter.isHeadersSent(res)) {
      res.end();
      return;
    }

    const body: ProblemDetails = {
      ...problem,
      instance: (req.url ?? "/").split("?", 1)[0] ?? "/",
      requestId,
    };

    httpAdapter.setHeader(res, "Content-Type", "application/problem+json");
    httpAdapter.reply(res, body, problem.statusCode);
  }
}
