import { createHash } from "node:crypto";
import { applyDecorators, type ExecutionContext, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  minutes,
  normalizeIp,
  Throttle,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from "@nestjs/throttler";
import type { AuthenticatedUser } from "./current-owner.js";

export const THROTTLE_SETS = ["default", "account", "user", "publicToken"] as const;
export type ThrottleSet = (typeof THROTTLE_SETS)[number];

export interface ThrottledRequest {
  ip?: string;
  body?: unknown;
  user?: AuthenticatedUser;
  params?: Record<string, string | undefined>;
}

const UNKNOWN_IP = "unknown";

export const clientIp = (req: ThrottledRequest): string =>
  (req.ip ? normalizeIp(req.ip) : undefined) || UNKNOWN_IP;

export const accountEmail = (req: ThrottledRequest): string => {
  const { body } = req;
  if (typeof body !== "object" || body === null || !("email" in body)) return "";
  const { email } = body;
  return typeof email === "string" ? email.trim().normalize("NFC").toLowerCase() : "";
};

export const accountTracker = (req: ThrottledRequest): string =>
  `${accountEmail(req)}|${clientIp(req)}`;

export const userTracker = (req: ThrottledRequest): string => req.user?.id ?? "";

export const publicToken = (req: ThrottledRequest): string => req.params?.token ?? "";

export const publicTokenTracker = (req: ThrottledRequest): string =>
  createHash("sha256").update(publicToken(req)).digest("hex");

const requestOf = (context: ExecutionContext): ThrottledRequest =>
  context.switchToHttp().getRequest<ThrottledRequest>();

const ACCOUNT_THROTTLE = "lanx:account-throttle";
const PUBLIC_TOKEN_THROTTLE = "lanx:public-token-throttle";
const reflector = new Reflector();

const hasFlag = (context: ExecutionContext, key: string): boolean =>
  reflector.getAllAndOverride<boolean | undefined>(key, [
    context.getHandler(),
    context.getClass(),
  ]) === true;

// The body email is only the caller's own account on auth routes; elsewhere it's someone else's.
export const AccountThrottle = (override?: { limit: number; ttl: number }) =>
  applyDecorators(
    SetMetadata(ACCOUNT_THROTTLE, true),
    ...(override ? [Throttle({ account: override })] : []),
  );

export const isAccountThrottled = (context: ExecutionContext): boolean =>
  hasFlag(context, ACCOUNT_THROTTLE);

export const PublicTokenThrottle = (override?: { limit: number; ttl: number }) =>
  applyDecorators(
    SetMetadata(PUBLIC_TOKEN_THROTTLE, true),
    ...(override ? [Throttle({ publicToken: override })] : []),
  );

export const isPublicTokenThrottled = (context: ExecutionContext): boolean =>
  hasFlag(context, PUBLIC_TOKEN_THROTTLE);

// Headers off: AppThrottlerGuard sends a plain Retry-After itself, not the package's Retry-After-<set>.
export const throttlerOptions = (storage: ThrottlerStorage): ThrottlerModuleOptions => ({
  storage,
  setHeaders: false,
  throttlers: [
    {
      name: "default",
      limit: 100,
      ttl: minutes(1),
      getTracker: (req) => clientIp(req),
    },
    {
      name: "account",
      limit: 5,
      ttl: minutes(15),
      getTracker: (req) => accountTracker(req),
      skipIf: (context) => !isAccountThrottled(context) || accountEmail(requestOf(context)) === "",
    },
    {
      name: "user",
      limit: 300,
      ttl: minutes(1),
      getTracker: (req) => userTracker(req),
      skipIf: (context) => !requestOf(context).user?.id,
    },
    {
      name: "publicToken",
      limit: 10,
      ttl: minutes(1),
      getTracker: (req) => publicTokenTracker(req),
      skipIf: (context) =>
        !isPublicTokenThrottled(context) || publicToken(requestOf(context)) === "",
    },
  ],
});
