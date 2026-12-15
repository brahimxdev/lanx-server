import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Res,
} from "@nestjs/common";
import { CurrentUser } from "@nestjs/authentication";
import type { NodeResponse } from "@nestjs/platform-node";
import { ApiBearerAuth, ApiNoContentResponse, ApiOkResponse } from "@nestjs/swagger";
import { authConfig, type AuthConfig } from "@/config/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { type AuthenticatedUser, uuid } from "@/core/http/index.js";
import { clearRefreshCookie } from "../refresh-cookie.js";
import { toUserSessionListResponse } from "./user-sessions.mapper.js";
import {
  type UserSessionListResponse,
  userSessionListResponseSchema,
} from "./user-sessions.schemas.js";
import { UserSessionsService } from "./user-sessions.service.js";

const currentSessionOf = (user: AuthenticatedUser): string => {
  if (!user.sessionId) throw new AppException(PlatformErrors.UNAUTHORIZED);
  return user.sessionId;
};

@Controller("auth/sessions")
@ApiBearerAuth("access-token")
export class UserSessionsController {
  constructor(
    private readonly userSessions: UserSessionsService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
  ) {}

  @Get()
  @ApiOkResponse({ standardSchema: userSessionListResponseSchema })
  async list(@CurrentUser() user: AuthenticatedUser): Promise<UserSessionListResponse> {
    return toUserSessionListResponse(await this.userSessions.list(user.id, user.sessionId));
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", { schema: uuid }) sessionId: string,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<void> {
    await this.userSessions.revokeOne(user.id, sessionId);
    if (sessionId === user.sessionId) clearRefreshCookie(res, this.auth);
  }

  @Post("revoke-others")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async revokeOthers(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.userSessions.revokeOthers(user.id, currentSessionOf(user));
  }
}
