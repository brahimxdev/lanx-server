import { NestFactory } from "@nestjs/core";
import { type NestNodeApplication, NodeAdapter } from "@nestjs/platform-node";
import qs from "qs";
import { appConfig, type AppConfig } from "./config/index.js";
import { AppModule } from "./app.module.js";
import { configureHttp, TRUSTED_PROXIES } from "./core/http/index.js";

async function bootstrap() {
  const app = await NestFactory.create<NestNodeApplication>(
    AppModule,
    new NodeAdapter({ querystringParser: (str) => qs.parse(str), trustProxy: TRUSTED_PROXIES }),
  );

  const config = app.get<AppConfig>(appConfig.KEY);

  app.setGlobalPrefix(`api/${config.apiVersion}`);
  configureHttp(app, config);

  app.enableShutdownHooks(["SIGTERM", "SIGINT"], { useProcessExit: true });

  await app.listen(config.port);
}
await bootstrap();
