import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AppExceptionFilter } from "./app-exception-filter.js";

/** Turns anything thrown during a request into an RFC 9457 problem+json response, app-wide. */
@Module({
  providers: [{ provide: APP_FILTER, useClass: AppExceptionFilter }],
})
export class ErrorsModule {}
