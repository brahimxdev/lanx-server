import type { CorsOptions, CorsOptionsDelegate, INestApplication } from "@nestjs/common";
import type { NodeTrustProxy } from "@nestjs/platform-node";
import type { IncomingMessage } from "node:http";
import type { AppConfig } from "@/config/index.js";
import { setupOpenApi } from "./openapi.js";

/**
 * Proxies whose `X-Forwarded-*` headers are trusted, so `req.ip` is the client behind the load
 * balancer. Only private-network peers: a client connecting from a public address can't spoof
 * its IP (and dodge per-IP rate limits) by sending its own `X-Forwarded-For`.
 */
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

/**
 * CORS, security headers, CSRF protection and the OpenAPI document (outside production). Called by
 * `main.ts` and the e2e setup, after `setGlobalPrefix` and before `app.init()`, so both run the
 * same HTTP pipeline.
 */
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
