import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from "@nestjs/swagger";
import type { AppConfig } from "@/config/index.js";

export const OPENAPI_PATH = "docs";

export const buildOpenApiDocument = (app: INestApplication, config: AppConfig): OpenAPIObject => {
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

  return SwaggerModule.createDocument(app, documentConfig);
};

export const setupOpenApi = (app: INestApplication, config: AppConfig): void => {
  if (config.isProd) return;

  SwaggerModule.setup(OPENAPI_PATH, app, () => buildOpenApiDocument(app, config), {
    useGlobalPrefix: false,
  });
};
