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
  const { docsOrigin } = config;

  app.enableCors(corsFor(frontEndOrigin, docsOrigin));
  app.useSecurityHeaders();
  app.enableCsrfProtection({
    trustedOrigins: docsOrigin === undefined ? [frontEndOrigin] : [frontEndOrigin, docsOrigin],
  });
  setupOpenApi(app, config);
};

/** A foreign origin gets no CORS headers at all, not even `Access-Control-Allow-Credentials`. */
const corsFor = (
  frontEndOrigin: string,
  docsOrigin: string | undefined,
): CorsOptionsDelegate<IncomingMessage> => {
  const shared: CorsOptions = {
    methods: CORS_METHODS,
    allowedHeaders: CORS_ALLOWED_HEADERS,
    exposedHeaders: CORS_EXPOSED_HEADERS,
  };
  const frontEnd: CorsOptions = { ...shared, origin: frontEndOrigin, credentials: true };
  // No credentials, so the refresh cookie never travels from the docs page.
  const docs: CorsOptions = { ...shared, origin: docsOrigin ?? false };
  const refused: CorsOptions = { origin: false };

  return (req, callback) => {
    const { origin } = req.headers;
    if (origin === frontEndOrigin) callback(null, frontEnd);
    else if (docsOrigin !== undefined && origin === docsOrigin) callback(null, docs);
    else callback(null, refused);
  };
};
