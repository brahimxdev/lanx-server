import { Module } from "@nestjs/common";
import { AppConfigModule } from "./config/config.module.js";
import { AppCacheModule } from "./core/cache/cache.module.js";
import { DatabaseModule } from "./core/database/database.module.js";
import { ErrorsModule } from "./core/errors/index.js";
import { HttpCoreModule } from "./core/http/index.js";
import { MailModule } from "./core/mail/index.js";
import { OutboxCoreModule } from "./core/outbox/index.js";
import { QueueCoreModule } from "./core/queues/index.js";
import { AppStorageModule } from "./core/storage/index.js";
import { TimeModule } from "./core/time/index.js";
import { FilesModule } from "./modules/files/files.module.js";

@Module({
  imports: [
    AppConfigModule,
    TimeModule,
    HttpCoreModule,
    ErrorsModule,
    DatabaseModule.forRoot("api"),
    AppCacheModule.forRoot("api"),
    QueueCoreModule.forRoot("api"),
    OutboxCoreModule.forRoot("api"),
    AppStorageModule.forRoot("api"),
    MailModule,
    FilesModule,
  ],
})
export class AppModule {}
