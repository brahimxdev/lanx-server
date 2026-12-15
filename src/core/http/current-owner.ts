import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

export interface AuthenticatedUser {
  readonly id: string;
  readonly emailVerified: boolean;
  // Absent on the OIDC handoff session, which is not a user session.
  readonly sessionId?: string;
}

declare module "@nestjs/authentication" {
  interface AuthenticationTypes {
    user: AuthenticatedUser;
  }
}

interface RequestWithUser {
  user?: AuthenticatedUser | null;
}

// A route without a user (@Public() or optional auth) answers 401.
export const CurrentOwner = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const ownerId = ctx.switchToHttp().getRequest<RequestWithUser>().user?.id;
  if (!ownerId) throw new AppException(PlatformErrors.UNAUTHORIZED);
  return ownerId;
});
