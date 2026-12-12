import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { AppConfig } from "@/config/index.js";

/** Served outside the `/api/<version>` prefix: `/docs` (UI) and `/docs-json` (the document). */
export const OPENAPI_PATH = "docs";

export const setupOpenApi = (app: INestApplication, config: AppConfig): void => {
  if (config.isProd) return;

  const documentConfig = new DocumentBuilder()
    .setTitle("Lanx API")
    .setVersion(config.apiVersion)
    .addServer(new URL(config.apiDomain).origin)
    .addBearerAuth()
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, documentConfig);

  SwaggerModule.setup(OPENAPI_PATH, app, documentFactory, { useGlobalPrefix: false });
};
