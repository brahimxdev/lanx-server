import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { CatsModule } from "./modules/cats/cats.module.js";
import { logger } from "./middleware/logger.middleware.js";
import { CatsController } from "./modules/cats/cats.controller.js";
import { ErrorModule } from "./errors/error.module.js";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { TransformInterceptor } from "./interceptors/transform-interceptor.js";
import { AppConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";

@Module({
  imports: [CatsModule, ErrorModule, AppConfigModule, DatabaseModule.forRoot("api"), AppCacheModule.forRoot("api")],
  providers: [{ provide: APP_INTERCEPTOR, useClass: TransformInterceptor }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(logger).forRoutes(CatsController);
  }
}
