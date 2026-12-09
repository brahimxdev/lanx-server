import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

/** The identity the authentication guard attaches to `request.user`. */
export interface AuthenticatedUser {
  readonly id: string;
}

interface RequestWithUser {
  user?: AuthenticatedUser;
}

/**
 * The authenticated owner's id. Until the auth module lands nothing sets `request.user`,
 * so every route using this answers 401; the auth guard only has to populate it.
 */
export const CurrentOwner = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const ownerId = ctx.switchToHttp().getRequest<RequestWithUser>().user?.id;
  if (!ownerId) throw new AppException(PlatformErrors.UNAUTHORIZED);
  return ownerId;
});
