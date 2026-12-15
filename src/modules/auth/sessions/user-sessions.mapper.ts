import type { UserSessionListResponse, UserSessionResponse } from "./user-sessions.schemas.js";
import type { UserSessionView } from "./user-sessions.service.js";

export const toUserSessionResponse = (session: UserSessionView): UserSessionResponse => ({
  id: session.id,
  current: session.current,
  deviceLabel: session.deviceLabel,
  signInMethod: session.signInMethod,
  userAgent: session.userAgent,
  ip: session.ip,
  createdAt: session.createdAt.toISOString(),
  lastSignedInAt: session.lastSignedInAt.toISOString(),
  lastActiveAt: session.lastActiveAt.toISOString(),
});

export const toUserSessionListResponse = (
  sessions: UserSessionView[],
): UserSessionListResponse => ({ data: sessions.map(toUserSessionResponse) });
