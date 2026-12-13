import { Body, Controller, HttpCode, HttpStatus, Inject, Post, Res } from "@nestjs/common";
import { Public } from "@nestjs/authentication";
import type { NodeResponse } from "@nestjs/platform-node";
import { ApiAcceptedResponse, ApiOkResponse } from "@nestjs/swagger";
import { hours, minutes, SkipThrottle, Throttle } from "@nestjs/throttler";
import { authConfig, type AuthConfig } from "@/config/index.js";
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
import { setRefreshCookie } from "./refresh-cookie.js";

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
}
