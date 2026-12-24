import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { nestOptions } from "./core/observability/observe.js";
import { WorkerModule } from "./worker.module.js";

const logger = new Logger("Worker");

const SHUTDOWN_TIMEOUT_MS = 8_000;

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    logger.log(`Received ${signal}, finishing active jobs...`);
    setTimeout(() => {
      logger.error(`Graceful shutdown took over ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
  });
}

process.on("unhandledRejection", (reason) => {
  logger.error(
    `Unhandled rejection: ${String(reason)}`,
    reason instanceof Error ? reason.stack : undefined,
  );
});
process.on("uncaughtException", (err) => {
  logger.fatal(`Uncaught exception: ${err.message}`, err.stack);
  process.exit(1);
});

const bootstrap = async () => {
  const app = await NestFactory.createApplicationContext(WorkerModule, nestOptions());

  app.enableShutdownHooks();

  logger.log("Worker started, waiting for jobs");
};
await bootstrap();
