import { defaultTraceIdGenerator, createObserveModule } from "@nestjs/observe";
import type { DynamicModule, NestApplicationOptions } from "@nestjs/common";
import { appConfig, type AppConfig, observeConfig, type ObserveConfig } from "@/config/index.js";
import { HEALTH_ROUTES } from "@/core/health/health.controller.js";
import type { AuthenticatedUser } from "@/core/http/current-owner.js";
import { resolveRequestId } from "@/core/http/request-id.js";
import { appLogger } from "./logger.js";

/**
 * The trace id of a request is its `X-Request-Id` (`resolveRequestId`): a well-formed incoming
 * one, otherwise a time-ordered id minted by Observe's default generator, written back to the
 * request so the middleware and the problem filter use it too. Non-HTTP work (jobs) keeps the
 * default.
 */
const traceIdGenerator = (req: unknown): string =>
  isHttpRequest(req)
    ? resolveRequestId(req, () => defaultTraceIdGenerator(undefined))
    : defaultTraceIdGenerator(req);

const isHttpRequest = (req: unknown): req is { headers: Record<string, unknown> } =>
  typeof req === "object" &&
  req !== null &&
  "headers" in req &&
  typeof req.headers === "object" &&
  req.headers !== null;

/** One pair per process: `ObserveModule` for the root module, `ObserveInstrument` for `NestFactory`. */
export const { ObserveModule, ObserveInstrument } = createObserveModule({ traceIdGenerator });

export type ObserveServiceId = "lanx-api" | "lanx-worker";

/**
 * NestJS Observe for one process. Import it **first** in the root module: before any BullMQ
 * module, so jobs still running at shutdown are reported. Off (nothing recorded or sent, no
 * keys needed) unless `observeConfig.enabled`.
 */
export const observeModule = (serviceId: ObserveServiceId): DynamicModule =>
  ObserveModule.forRootAsync({
    inject: [observeConfig.KEY, appConfig.KEY],
    useFactory: (observe: ObserveConfig, app: AppConfig) => {
      const tags = { env: app.environment };
      return {
        enabled: observe.enabled,
        ...(observe.appKey === undefined ? {} : { appKey: observe.appKey }),
        ...(observe.appSecret === undefined ? {} : { appSecret: observe.appSecret }),
        serviceId,
        forwardLogs: observe.forwardLogs,
        tracesSampleRate: observe.tracesSampleRate,
        http: {
          ignore: HEALTH_ROUTES.map((route) => `/${route}`),
          getUserId: (req: { user?: AuthenticatedUser }) => req.user?.id ?? "anonymous",
          tags,
        },
        jobs: { tags },
      };
    },
  });

/**
 * `NestFactory` options for both processes: Observe's instrumentation and the process logger.
 * With an explicit HTTP adapter, pass them as the **third** argument of `NestFactory.create`:
 * as the second they are silently dropped and nothing is recorded.
 */
export const nestOptions = (): NestApplicationOptions => {
  const logger = appLogger();
  return {
    ...(ObserveInstrument ? { instrument: ObserveInstrument } : {}),
    ...(logger ? { logger } : {}),
  };
};
