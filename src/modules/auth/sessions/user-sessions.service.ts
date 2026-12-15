import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { type TokenPair, TokenService } from "@nestjs/authentication";
import { toMs } from "@/config/duration.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { uuid } from "@/core/http/index.js";
import { Clock } from "@/core/time/index.js";
import type { SessionRevokeReason, SignInMethod, UserSessionRow } from "../auth.tables.js";
import { AccessTokenRevocationList } from "./access-token-revocation-list.js";
import { deviceLabelFor } from "./device-label.js";
import type { SignInContext } from "./sign-in-context.js";
import { type SessionRevokeScope, UserSessionsRepository } from "./user-sessions.repository.js";

export const REFRESH_FAMILY_ABSOLUTE_TTL = "90d";
export const SESSION_CLAIM = "sid";

const SESSION_TTL_MS = toMs(REFRESH_FAMILY_ABSOLUTE_TTL);
const ACTIVITY_RESOLUTION_MS = 5 * 60 * 1000;

const isSessionId = (value: unknown): value is string => uuid.safeParse(value).success;

// Mirrors the package's refresh-token ids (sha256, base64url); its helper isn't exported.
const refreshTokenId = (token: string): string =>
  createHash("sha256").update(token).digest("base64url");

const legacySignInMethod = (claims: Record<string, unknown>): SignInMethod =>
  Array.isArray(claims.amr) && claims.amr.includes("pwd") ? "password" : "oidc";

export interface SignInOptions {
  method: SignInMethod;
  claims?: Record<string, unknown>;
}

export interface SessionTokens {
  tokens: TokenPair;
  sessionId: string;
}

export interface UserSessionView extends UserSessionRow {
  current: boolean;
}

@Injectable()
export class UserSessionsService {
  constructor(
    private readonly repository: UserSessionsRepository,
    private readonly tokens: TokenService,
    private readonly revocationList: AccessTokenRevocationList,
    private readonly clock: Clock,
  ) {}

  async signIn(
    userId: string,
    context: SignInContext,
    { method, claims }: SignInOptions,
  ): Promise<SessionTokens> {
    const sessionId = await this.startForDevice(userId, context, method);
    const tokens = await this.tokens.issue(userId, {
      method,
      claims: { ...claims, [SESSION_CLAIM]: sessionId },
    });
    return { tokens, sessionId };
  }

  refresh(refreshToken: string, context: SignInContext): Promise<TokenPair> {
    return this.tokens.refresh(refreshToken, {
      claims: (current, userId) => this.claimsOnRefresh(current, userId, context),
    });
  }

  async list(userId: string, currentSessionId: string | undefined): Promise<UserSessionView[]> {
    const rows = await this.repository.listActive(userId, this.clock.now());
    return rows.map((row) => ({ ...row, current: row.id === currentSessionId }));
  }

  // Unknown tokens are ignored, unrevealed (RFC 7009 §2.2).
  async signOut(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const sessionId = await this.repository.sessionIdOfRefreshToken(refreshTokenId(refreshToken));
    await this.tokens.revoke(refreshToken);
    if (isSessionId(sessionId)) await this.revoke({ sessionId }, "sign-out");
  }

  async revokeOne(userId: string, sessionId: string): Promise<void> {
    const revoked = await this.revoke({ userId, sessionId }, "revoked-by-user");
    if (revoked.length === 0) throw new AppException(PlatformErrors.NOT_FOUND);
  }

  async revokeOthers(userId: string, currentSessionId: string): Promise<void> {
    await this.revoke({ userId, exceptSessionId: currentSessionId }, "revoked-by-user");
  }

  async revokeAll(userId: string, reason: SessionRevokeReason): Promise<void> {
    await this.revoke({ userId }, reason);
  }

  async revokeFamily(familyId: string, reason: SessionRevokeReason): Promise<void> {
    const sessionId = await this.repository.sessionIdOfFamily(familyId);
    if (isSessionId(sessionId)) await this.revoke({ sessionId }, reason);
  }

  private async startForDevice(
    userId: string,
    { device, userAgent, ip }: SignInContext,
    method: SignInMethod,
  ): Promise<string> {
    const now = this.clock.now();
    return this.repository.startForDevice({
      userId,
      deviceIdHash: device.idHash,
      signInMethod: method,
      userAgent,
      deviceLabel: deviceLabelFor(userAgent),
      ip,
      now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    });
  }

  // Families issued before user sessions existed carry no sid: they get one on their next refresh.
  private async claimsOnRefresh(
    current: Record<string, unknown>,
    userId: string,
    context: SignInContext,
  ): Promise<Record<string, unknown>> {
    const sessionId = current[SESSION_CLAIM];
    if (sessionId === undefined) {
      const started = await this.startForDevice(userId, context, legacySignInMethod(current));
      return { ...current, [SESSION_CLAIM]: started };
    }

    const now = this.clock.now();
    const session = isSessionId(sessionId)
      ? await this.repository.findActive(sessionId, now)
      : undefined;
    if (session?.userId !== userId) throw new AppException(PlatformErrors.INVALID_TOKEN);

    await this.repository.touch(session.id, now, new Date(now.getTime() - ACTIVITY_RESOLUTION_MS));
    return current;
  }

  // Postgres first: if Redis fails, the session still can't refresh, and its access tokens expire.
  private async revoke(scope: SessionRevokeScope, reason: SessionRevokeReason): Promise<string[]> {
    const ids = await this.repository.revoke(scope, reason, this.clock.now());
    await this.revocationList.revokeSessions(ids);
    return ids;
  }
}
