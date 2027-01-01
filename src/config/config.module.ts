import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { appConfig } from "./app.config.js";
import { authConfig } from "./auth.config.js";
import { dbConfig } from "./database.config.js";
import { emailConfig } from "./email.config.js";
import { filesConfig } from "./files.config.js";
import { observeConfig } from "./observe.config.js";
import { paymentsConfig } from "./payments.config.js";
import { pdfConfig } from "./pdf.config.js";
import { publicLinksConfig } from "./public-links.config.js";
import { redisConfig } from "./redis.config.js";
import { storageConfig } from "./storage.config.js";

const nodeEnv = process.env.NODE_ENV ?? "development";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      ignoreEnvFile: nodeEnv === "production",
      load: [
        appConfig,
        dbConfig,
        redisConfig,
        authConfig,
        emailConfig,
        storageConfig,
        filesConfig,
        observeConfig,
        publicLinksConfig,
        pdfConfig,
        paymentsConfig,
      ],
    }),
  ],
})
export class AppConfigModule {}
