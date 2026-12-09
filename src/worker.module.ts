import { Module } from "@nestjs/common";
import { AppConfigModule } from "./config/config.module.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";
import { QueueCoreModule } from "./core/queues/index.js";
import { MailWorkerModule } from "./core/mail/index.js";
import { AppStorageModule } from "./core/storage/index.js";
import { TimeModule } from "./core/time/index.js";
import { FilesModule } from "./modules/files/files.module.js";

@Module({
  imports: [
    AppConfigModule,
    TimeModule,
    DatabaseModule.forRoot("worker"),
    AppCacheModule.forRoot("worker"),
    QueueCoreModule.forRoot("worker"),
    AppStorageModule.forRoot("worker"),
    MailWorkerModule,
    FilesModule,
  ],
})
export class WorkerModule {}
