import { NestFactory } from "@nestjs/core";
import { type NestNodeApplication, NodeAdapter } from "@nestjs/platform-node";
import { AppModule } from "./app.module.js";
import qs from "qs";

async function bootstrap() {
  const app = await NestFactory.create<NestNodeApplication>(
    AppModule,
    new NodeAdapter({ querystringParser: (str) => qs.parse(str) }),
  );

  app.setGlobalPrefix("api/v1");

  app.enableShutdownHooks(["SIGTERM", "SIGINT"], { useProcessExit: true });

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
