import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

/** The identity `LanxJwtProvider` resolves, which the authentication guard sets as `request.user`. */
export interface AuthenticatedUser {
  readonly id: string;
  readonly emailVerified: boolean;
}

declare module "@nestjs/authentication" {
  interface AuthenticationTypes {
    user: AuthenticatedUser;
  }
}

interface RequestWithUser {
  user?: AuthenticatedUser | null;
}

/**
 * The authenticated owner's id, from `request.user`: `@nestjs/authentication`'s global guard sets
 * it on every route that isn't `@Public()`. A route without a user (a `@Public()` or optional one)
 * answers 401.
 */
export const CurrentOwner = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const ownerId = ctx.switchToHttp().getRequest<RequestWithUser>().user?.id;
  if (!ownerId) throw new AppException(PlatformErrors.UNAUTHORIZED);
  return ownerId;
});
