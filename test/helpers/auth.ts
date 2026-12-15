import type { INestApplication } from "@nestjs/common";
import type { TokenPair } from "@nestjs/authentication";
import { resolveDevice } from "@/modules/auth/sessions/sign-in-context.js";
import {
  type SessionTokens,
  UserSessionsService,
} from "@/modules/auth/sessions/user-sessions.service.js";

export const signInOnNewDevice = (
  app: INestApplication,
  userId: string,
  { deviceId, userAgent = null }: { deviceId?: string; userAgent?: string | null } = {},
): Promise<SessionTokens> =>
  app
    .get(UserSessionsService)
    .signIn(
      userId,
      { device: resolveDevice(deviceId, undefined), userAgent, ip: "203.0.113.7" },
      { method: "password", claims: { amr: ["pwd"] } },
    );

export const issueTokens = async (app: INestApplication, userId: string): Promise<TokenPair> =>
  (await signInOnNewDevice(app, userId)).tokens;

export const issueAccessToken = async (app: INestApplication, userId: string): Promise<string> =>
  (await issueTokens(app, userId)).accessToken;

export const authHeader = (token: string): { Authorization: string } => ({
  Authorization: `Bearer ${token}`,
});
