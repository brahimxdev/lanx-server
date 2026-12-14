import { ConsoleLogger, type LoggerService } from "@nestjs/common";

/**
 * The process logger: JSON lines to stdout outside development (one object per line, with
 * NestJS Observe's `traceId` field), Nest's coloured text in development.
 */
export const appLogger = (): LoggerService | undefined => {
  const environment = process.env.APP_ENV ?? process.env.NODE_ENV ?? "development";
  return environment === "development" ? undefined : new ConsoleLogger({ json: true });
};
