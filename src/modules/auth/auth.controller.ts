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
import { hours, minutes, Throttle } from "@nestjs/throttler";
import { authConfig, type AuthConfig, REFRESH_COOKIE_NAME } from "@/config/index.js";
import { AppException, PlatformErrors } from "@/core/errors/index.js";
import { AccountThrottle, CurrentOwner } from "@/core/http/index.js";
import { toUserResponse } from "@/modules/users/users.mapper.js";
import { type UserResponse, userResponseSchema } from "@/modules/users/users.schemas.js";
import { toTokenResponse } from "./auth.mapper.js";
import {
  type ChangePasswordRequest,
  changePasswordRequestSchema,
  PASSWORD_RESET_SENT,
  type PasswordResetConfirmCodeRequest,
  passwordResetConfirmCodeSchema,
  type PasswordResetConfirmRequest,
  passwordResetConfirmSchema,
  type PasswordResetRequest,
  passwordResetRequestSchema,
  type PasswordResetSentResponse,
  passwordResetSentResponseSchema,
  SIGN_UP_ACCEPTED,
  type SignInRequest,
  signInRequestSchema,
  type SignUpRequest,
  signUpRequestSchema,
  type SignUpResponse,
  signUpResponseSchema,
  type TokenResponse,
  tokenResponseSchema,
  VERIFICATION_SENT,
  type VerificationSentResponse,
  verificationSentResponseSchema,
  type VerifyEmailCodeRequest,
  verifyEmailCodeRequestSchema,
  type VerifyEmailRequest,
  verifyEmailRequestSchema,
} from "./auth.schemas.js";
import { AuthService } from "./auth.service.js";
import { clearRefreshCookie, setRefreshCookie } from "./refresh-cookie.js";
import { RefreshCsrfGuard } from "./refresh-csrf.guard.js";
import {
  CurrentSignInContext,
  type SignInContext,
  setDeviceCookie,
} from "./sessions/sign-in-context.js";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
  ) {}

  @Public()
  @Post("sign-up")
  @Throttle({ default: { limit: 10, ttl: hours(1) } })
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
  @Throttle({ default: { limit: 30, ttl: minutes(15) } })
  @AccountThrottle()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  async signIn(
    @Body({ schema: signInRequestSchema }) body: SignInRequest,
    @CurrentSignInContext() context: SignInContext,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<TokenResponse> {
    const signedIn = await this.authService.signIn(body, context);
    setDeviceCookie(res, context.device, this.auth);
    setRefreshCookie(res, signedIn.tokens.refreshToken, this.auth);
    return toTokenResponse(signedIn);
  }

  @Public()
  @Post("refresh")
  @UseGuards(RefreshCsrfGuard)
  @Throttle({ default: { limit: 60, ttl: minutes(1) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  async refresh(
    @Cookies(REFRESH_COOKIE_NAME) refreshToken: string | undefined,
    @CurrentSignInContext() context: SignInContext,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<TokenResponse> {
    if (!refreshToken) throw new AppException(PlatformErrors.UNAUTHORIZED);
    try {
      const refreshed = await this.authService.refresh(refreshToken, context);
      setDeviceCookie(res, context.device, this.auth);
      setRefreshCookie(res, refreshed.tokens.refreshToken, this.auth);
      return toTokenResponse(refreshed);
    } catch (err) {
      if (err instanceof AppException && err.code === PlatformErrors.INVALID_TOKEN.code) {
        clearRefreshCookie(res, this.auth);
      }
      throw err;
    }
  }

  // 204 with or without a known cookie (RFC 7009).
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

  @Public()
  @Post("email/verify")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: userResponseSchema })
  async verifyEmail(
    @Body({ schema: verifyEmailRequestSchema }) { token }: VerifyEmailRequest,
  ): Promise<UserResponse> {
    const { user, avatarUrl } = await this.authService.verifyEmail(token);
    return toUserResponse(user, avatarUrl);
  }

  @Post("email/verify-code")
  @ApiBearerAuth("access-token")
  @Throttle({ user: { limit: 10, ttl: minutes(15) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: userResponseSchema })
  async verifyEmailCode(
    @CurrentOwner() ownerId: string,
    @Body({ schema: verifyEmailCodeRequestSchema }) { code }: VerifyEmailCodeRequest,
  ): Promise<UserResponse> {
    const { user, avatarUrl } = await this.authService.verifyEmailCode(ownerId, code);
    return toUserResponse(user, avatarUrl);
  }

  @Post("email/verification")
  @ApiBearerAuth("access-token")
  @Throttle({ user: { limit: 3, ttl: minutes(15) } })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ standardSchema: verificationSentResponseSchema })
  async resendVerification(@CurrentOwner() ownerId: string): Promise<VerificationSentResponse> {
    await this.authService.resendVerification(ownerId);
    return VERIFICATION_SENT;
  }

  // The same 202 either way, at once: the package finds the account after the response.
  @Public()
  @Post("password-reset/request")
  @Throttle({ default: { limit: 10, ttl: minutes(15) } })
  @AccountThrottle({ limit: 3, ttl: minutes(15) })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ standardSchema: passwordResetSentResponseSchema })
  requestPasswordReset(
    @Body({ schema: passwordResetRequestSchema }) { email }: PasswordResetRequest,
  ): PasswordResetSentResponse {
    this.authService.requestPasswordReset(email);
    return PASSWORD_RESET_SENT;
  }

  // No throttle of its own: the 256-bit token makes guessing pointless.
  @Public()
  @Post("password-reset/confirm")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async confirmPasswordReset(
    @Body({ schema: passwordResetConfirmSchema }) { token, password }: PasswordResetConfirmRequest,
  ): Promise<void> {
    await this.authService.confirmPasswordReset(token, password);
  }

  @Public()
  @Post("password-reset/confirm-code")
  @Throttle({ default: { limit: 10, ttl: minutes(15) } })
  @AccountThrottle({ limit: 5, ttl: minutes(15) })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async confirmPasswordResetCode(
    @Body({ schema: passwordResetConfirmCodeSchema })
    { email, code, password }: PasswordResetConfirmCodeRequest,
  ): Promise<void> {
    await this.authService.confirmPasswordResetCode(email, code, password);
  }

  @Post("password")
  @ApiBearerAuth("access-token")
  @Throttle({ user: { limit: 10, ttl: minutes(15) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: tokenResponseSchema })
  async changePassword(
    @CurrentOwner() ownerId: string,
    @Body({ schema: changePasswordRequestSchema }) body: ChangePasswordRequest,
    @CurrentSignInContext() context: SignInContext,
    @Res({ passthrough: true }) res: NodeResponse,
  ): Promise<TokenResponse> {
    const changed = await this.authService.changePassword(ownerId, body, context);
    setDeviceCookie(res, context.device, this.auth);
    setRefreshCookie(res, changed.tokens.refreshToken, this.auth);
    return toTokenResponse(changed);
  }
}
