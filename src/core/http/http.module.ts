import { type MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { APP_GUARD, APP_PIPE } from "@nestjs/core";
import { appConfig, type AppConfig } from "@/config/index.js";
import { DevOwnerGuard } from "./dev-owner.guard.js";
import { requestIdMiddleware } from "./request-id.js";
import { createValidationPipe } from "./validation.js";

/** Request ids and schema validation, app-wide. */
@Module({
  providers: [
    { provide: APP_PIPE, useFactory: createValidationPipe },
    // TEMPORARY until the auth module lands; does nothing outside development.
    {
      provide: APP_GUARD,
      inject: [appConfig.KEY],
      useFactory: (app: AppConfig) => new DevOwnerGuard(app.isDev),
    },
  ],
})
export class HttpCoreModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(requestIdMiddleware).forRoutes("{*path}");
  }
}
