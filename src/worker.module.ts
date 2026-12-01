import { Module } from "@nestjs/common";
import { AppConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";

@Module({
  imports: [AppConfigModule, DatabaseModule.forRoot("worker"), AppCacheModule.forRoot("worker")],
})
export class WorkerModule {}
