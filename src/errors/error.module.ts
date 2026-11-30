import { type MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_PIPE } from "@nestjs/core";
import { AppExceptionFilter } from "./app-exception-filter.js";
import { requestIdMiddleware } from "./request-id.js";
import { createValidationPipe } from "./validation.js";

/** Request ids, schema validation and the problem+json error body, app-wide. */
@Module({
  providers: [
    { provide: APP_FILTER, useClass: AppExceptionFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class ErrorModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(requestIdMiddleware).forRoutes("*");
  }
}
