import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { NestFactory } from "@nestjs/core";
import { NodeAdapter } from "@nestjs/platform-node";
import { appConfig, type AppConfig } from "./config/index.js";
import { AppModule } from "./app.module.js";
import { HEALTH_ROUTES } from "./core/health/index.js";
import { buildOpenApiDocument } from "./core/http/index.js";

const exportOpenApi = async (outFile: string) => {
  const app = await NestFactory.create(AppModule, new NodeAdapter(), {
    logger: ["error", "warn"],
  });
  const config = app.get<AppConfig>(appConfig.KEY);
  app.setGlobalPrefix(`api/${config.apiVersion}`, { exclude: HEALTH_ROUTES });

  const document = buildOpenApiDocument(app, config);
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(document, null, 2)}\n`);
  await app.close();
};

const outFile = process.argv[2];
if (!outFile) {
  console.error("Usage: npm run openapi:export -- <output file>");
  process.exit(1);
}
await exportOpenApi(outFile);
