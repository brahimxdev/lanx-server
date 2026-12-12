import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { AppConfig } from "@/config/index.js";

/** Served outside the `/api/<version>` prefix: `/docs` (UI) and `/docs-json` (the document). */
export const OPENAPI_PATH = "docs";

export const setupOpenApi = (app: INestApplication, config: AppConfig): void => {
  if (config.isProd) return;

  const documentConfig = new DocumentBuilder()
    .setTitle("Lanx API")
    .setDescription(
      `API documentation for Lanx.

      Lanx is a freelancer management platform that helps
      freelancers manage clients, proposals, contracts,
      projects, invoices and payments.

      This API documentation describes the available
      endpoints, request schemas and responses.`,
    )
    .setVersion(config.apiVersion)
    .addServer(new URL(config.apiDomain).origin)
    .addBearerAuth(
      {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Enter your access token",
      },
      "access-token",
    )
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, documentConfig);

  SwaggerModule.setup(OPENAPI_PATH, app, documentFactory, { useGlobalPrefix: false });
};
