import { defaultTraceIdGenerator, createObserveModule } from "@nestjs/observe";
import type { DynamicModule, NestApplicationOptions } from "@nestjs/common";
import { appConfig, type AppConfig, observeConfig, type ObserveConfig } from "@/config/index.js";
import { HEALTH_ROUTES } from "@/core/health/health.controller.js";
import type { AuthenticatedUser } from "@/core/http/current-owner.js";
import { resolveRequestId } from "@/core/http/request-id.js";
import { appLogger } from "./logger.js";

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

export const { ObserveModule, ObserveInstrument } = createObserveModule({ traceIdGenerator });

export type ObserveServiceId = "lanx-api" | "lanx-worker";

// Import first in the root module, before any BullMQ module, so jobs running at shutdown are reported.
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

// With an explicit HTTP adapter, pass these as the third argument of NestFactory.create: as the second they are silently dropped.
export const nestOptions = (): NestApplicationOptions => {
  const logger = appLogger();
  return {
    ...(ObserveInstrument ? { instrument: ObserveInstrument } : {}),
    ...(logger ? { logger } : {}),
  };
};
