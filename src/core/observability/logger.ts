import { ConsoleLogger, type LoggerService } from "@nestjs/common";

export const appLogger = (): LoggerService | undefined => {
  const environment = process.env.APP_ENV ?? process.env.NODE_ENV ?? "development";
  return environment === "development" ? undefined : new ConsoleLogger({ json: true });
};
