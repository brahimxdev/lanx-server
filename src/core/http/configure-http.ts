import type { CorsOptions, CorsOptionsDelegate, INestApplication } from "@nestjs/common";
import type { NodeTrustProxy } from "@nestjs/platform-node";
import type { IncomingMessage } from "node:http";
import type { AppConfig } from "@/config/index.js";
import { setupOpenApi } from "./openapi.js";

// Private-network peers only, so a public client can't spoof its IP to dodge per-IP limits.
export const TRUSTED_PROXIES: NodeTrustProxy = ["loopback", "linklocal", "uniquelocal"];

const CORS_METHODS = ["GET", "POST", "PATCH", "DELETE"];
const CORS_ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "Idempotency-Key",
  "X-Request-Id",
  "X-Requested-With",
];
const CORS_EXPOSED_HEADERS = ["X-Request-Id", "Retry-After", "Idempotent-Replayed"];

// Shared by main.ts and the e2e setup so both run the same HTTP pipeline.
export const configureHttp = (app: INestApplication, config: AppConfig): void => {
  const frontEndOrigin = new URL(config.frontEndDomain).origin;

  app.enableCors(corsFor(frontEndOrigin));
  app.useSecurityHeaders();
  app.enableCsrfProtection({ trustedOrigins: [frontEndOrigin] });
  setupOpenApi(app, config);
};

/** A foreign origin gets no CORS headers at all, not even `Access-Control-Allow-Credentials`. */
const corsFor = (allowedOrigin: string): CorsOptionsDelegate<IncomingMessage> => {
  const allowed: CorsOptions = {
    origin: allowedOrigin,
    credentials: true,
    methods: CORS_METHODS,
    allowedHeaders: CORS_ALLOWED_HEADERS,
    exposedHeaders: CORS_EXPOSED_HEADERS,
  };
  const refused: CorsOptions = { origin: false };

  return (req, callback) => {
    callback(null, req.headers.origin === allowedOrigin ? allowed : refused);
  };
};
