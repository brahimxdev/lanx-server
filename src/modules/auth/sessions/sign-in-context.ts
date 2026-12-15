import { createHash, randomBytes } from "node:crypto";
import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { getRequestCookie } from "@nestjs/core/helpers/cookies/request-cookies.js";
import { normalizeIp } from "@nestjs/throttler";
import type { NodeResponse } from "@nestjs/platform-node";
import type { AuthConfig } from "@/config/index.js";

export const DEVICE_COOKIE_NAME = "lanx_did";
export const DEVICE_ID_HEADER = "x-device-id";

// Browsers cap cookie lifetime at 400 days.
const DEVICE_COOKIE_MAX_AGE_MS = 400 * 24 * 60 * 60 * 1000;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const USER_AGENT_MAX_LENGTH = 512;

export interface Device {
  readonly id: string;
  readonly idHash: string;
  readonly isNew: boolean;
}

export interface SignInContext {
  readonly device: Device;
  readonly userAgent: string | null;
  readonly ip: string | null;
}

interface ContextRequest {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}

const hashDeviceId = (id: string): string => createHash("sha256").update(id).digest("base64url");

const validDeviceId = (value: unknown): string | undefined =>
  typeof value === "string" && DEVICE_ID_PATTERN.test(value) ? value : undefined;

export const resolveDevice = (headerValue: unknown, cookieValue: unknown): Device => {
  const known = validDeviceId(headerValue) ?? validDeviceId(cookieValue);
  const id = known ?? randomBytes(16).toString("base64url");
  return { id, idHash: hashDeviceId(id), isNew: known === undefined };
};

export const signInContextOf = (req: ContextRequest): SignInContext => {
  const userAgent = req.headers["user-agent"];
  return {
    device: resolveDevice(req.headers[DEVICE_ID_HEADER], getRequestCookie(req, DEVICE_COOKIE_NAME)),
    userAgent: typeof userAgent === "string" ? userAgent.slice(0, USER_AGENT_MAX_LENGTH) : null,
    ip: req.ip ? normalizeIp(req.ip) || null : null,
  };
};

export const CurrentSignInContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): SignInContext =>
    signInContextOf(ctx.switchToHttp().getRequest<ContextRequest>()),
);

type DeviceCookieConfig = Pick<
  AuthConfig,
  "refreshCookiePath" | "refreshCookieSecure" | "refreshCookieSameSite"
>;

export const setDeviceCookie = (
  res: NodeResponse,
  device: Device,
  auth: DeviceCookieConfig,
): void => {
  if (!device.isNew) return;
  res.cookie(DEVICE_COOKIE_NAME, device.id, {
    httpOnly: true,
    secure: auth.refreshCookieSecure,
    sameSite: auth.refreshCookieSameSite,
    path: auth.refreshCookiePath,
    maxAge: DEVICE_COOKIE_MAX_AGE_MS,
  });
};
