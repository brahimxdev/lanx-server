import type { ExecutionContext } from "@nestjs/common";
import {
  minutes,
  normalizeIp,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from "@nestjs/throttler";
import type { AuthenticatedUser } from "./current-owner.js";

export const THROTTLE_SETS = ["default", "account", "user"] as const;
export type ThrottleSet = (typeof THROTTLE_SETS)[number];

export interface ThrottledRequest {
  ip?: string;
  body?: unknown;
  user?: AuthenticatedUser;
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

const requestOf = (context: ExecutionContext): ThrottledRequest =>
  context.switchToHttp().getRequest<ThrottledRequest>();

/**
 * The `ThrottlerModule` options. Keys come from the package's default generator (route +
 * set + tracker), so each limit counts per route.
 *
 * Headers are off: `AppThrottlerGuard` sends a plain `Retry-After` on a 429 itself (the package
 * would send `Retry-After-<set>` for named sets), and no `X-RateLimit-*` headers.
 */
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
      skipIf: (context) => accountEmail(requestOf(context)) === "",
    },
    {
      name: "user",
      limit: 300,
      ttl: minutes(1),
      getTracker: (req) => userTracker(req),
      skipIf: (context) => !requestOf(context).user?.id,
    },
  ],
});
