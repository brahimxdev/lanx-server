import { type MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";
import { requestIdMiddleware } from "./request-id.js";
import { createValidationPipe } from "./validation.js";

/** Request ids and schema validation, app-wide. */
@Module({
  providers: [{ provide: APP_PIPE, useFactory: createValidationPipe }],
})
export class HttpCoreModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(requestIdMiddleware).forRoutes("{*path}");
  }
}
