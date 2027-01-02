import { NestFactory } from "@nestjs/core";
import { type NestNodeApplication, NodeAdapter } from "@nestjs/platform-node";
import qs from "qs";
import { appConfig, type AppConfig } from "./config/index.js";
import { AppModule } from "./app.module.js";
import { HEALTH_ROUTES } from "./core/health/index.js";
import { nestOptions } from "./core/observability/observe.js";
import { configureHttp, TRUSTED_PROXIES } from "./core/http/index.js";

const bootstrap = async () => {
  const app = await NestFactory.create<NestNodeApplication>(
    AppModule,
    new NodeAdapter({ querystringParser: (str) => qs.parse(str), trustProxy: TRUSTED_PROXIES }),
    // Third argument with an explicit adapter: as the second, Observe would be dropped.
    // Raw body: webhook signatures cover the exact bytes received.
    { ...nestOptions(), rawBody: true },
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  // Probes call /health/live and /health/ready, outside the versioned prefix.
  app.setGlobalPrefix(`api/${config.apiVersion}`, { exclude: HEALTH_ROUTES });
  configureHttp(app, config);

  app.enableShutdownHooks(["SIGTERM", "SIGINT"], { useProcessExit: true });

  await app.listen(config.port);
};
await bootstrap();
