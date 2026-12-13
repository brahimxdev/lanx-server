import {
  Body,
  Controller,
  Cookies,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Public } from "@nestjs/authentication";
import type { NodeResponse } from "@nestjs/platform-node";
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { hours, minutes, SkipThrottle, Throttle } from "@nestjs/throttler";
import { authConfig, type AuthConfig, REFRESH_COOKIE_NAME } from "@/config/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { CurrentOwner } from "@/core/http/index.js";
import { toTokenResponse } from "./auth.mapper.js";
import {
  SIGN_UP_ACCEPTED,
  type SignInRequest,
  signInRequestSchema,
  type SignUpRequest,
  signUpRequestSchema,
  type SignUpResponse,
  signUpResponseSchema,
  type TokenResponse,
  tokenResponseSchema,
} from "./auth.schemas.js";
import { AuthService } from "./auth.service.js";
import { clearRefreshCookie, setRefreshCookie } from "./refresh-cookie.js";
import { RefreshCsrfGuard } from "./refresh-csrf.guard.js";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
  ) {}

  /** Always `202` with the same body, whether the email was new or taken (TRD §6). */
  @Public()
  @Post("sign-up")
  @Throttle({ default: { limit: 10, ttl: hours(1) } })
  @SkipThrottle({ account: true })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ standardSchema: signUpResponseSchema })
  async signUp(
    @Body({ schema: signUpRequestSchema }) body: SignUpRequest,
  ): Promise<SignUpResponse> {
    await this.authService.signUp(body);
    return SIGN_UP_ACCEPTED;
  }

  @Public()
  @Post("sign-in")
  @Throttle({
    default: { limit: 30, ttl: minutes(15) },
    account: { limit: 5, ttl: minutes(15) },
  })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  async signIn(
    @Body({ schema: signInRequestSchema }) body: SignInRequest,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<TokenResponse> {
    const signedIn = await this.authService.signIn(body);
    setRefreshCookie(res, signedIn.tokens.refreshToken, this.auth);
    return toTokenResponse(signedIn);
  }

  /**
   * Rotates the refresh cookie for a new access token (TRD §6). A refused token clears the
   * cookie, so the browser stops sending it.
   */
  @Public()
  @Post("refresh")
  @UseGuards(RefreshCsrfGuard)
  @Throttle({ default: { limit: 60, ttl: minutes(1) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  async refresh(
    @Cookies(REFRESH_COOKIE_NAME) refreshToken: string | undefined,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<TokenResponse> {
    if (!refreshToken) throw new AppException(PlatformErrors.UNAUTHORIZED);
    try {
      const refreshed = await this.authService.refresh(refreshToken);
      setRefreshCookie(res, refreshed.tokens.refreshToken, this.auth);
      return toTokenResponse(refreshed);
    } catch (err) {
      if (err instanceof AppException && err.code === PlatformErrors.INVALID_TOKEN.code) {
        clearRefreshCookie(res, this.auth);
      }
      throw err;
    }
  }

  /** Revokes this device's refresh family. `204` with or without a known cookie (RFC 7009). */
  @Public()
  @Post("sign-out")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async signOut(
    @Cookies(REFRESH_COOKIE_NAME) refreshToken: string | undefined,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<void> {
    await this.authService.signOut(refreshToken);
    clearRefreshCookie(res, this.auth);
  }

  @Post("sign-out-everywhere")
  @ApiBearerAuth("access-token")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async signOutEverywhere(
    @CurrentOwner() ownerId: string,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<void> {
    await this.authService.signOutEverywhere(ownerId);
    clearRefreshCookie(res, this.auth);
  }
}
