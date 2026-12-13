import { Module } from "@nestjs/common";
import { AuthenticationModule, type AuthenticationModuleOptions } from "@nestjs/authentication";
import { type AppConfig, appConfig, type AuthConfig, authConfig } from "@/config/index.js";
import { toMs } from "@/config/duration.js";
import { MailModule } from "@/core/mail/index.js";
import { Clock } from "@/core/time/index.js";
import { UsersModule } from "@/modules/users/users.module.js";
import { AuthEventsLogger } from "./auth-events.logger.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { DrizzleAuthenticationStore } from "./drizzle-authentication.store.js";
import { LanxEmailVerificationHandler } from "./email-verification.handler.js";
import { LanxJwtProvider } from "./lanx-jwt.provider.js";
import { LanxPasswordResetHandler } from "./password-reset.handler.js";
import { CredentialsService } from "./users-credentials.adapter.js";

/** A refresh family lives at most this long, however often it is refreshed. */
const REFRESH_FAMILY_ABSOLUTE_TTL = "90d";
/** Sessions only carry the OIDC hand-over (02-12), so they are short. */
const SESSION_TTL = "10m";

export const authenticationOptions = (
  auth: AuthConfig,
  app: AppConfig,
  clock: Clock,
): AuthenticationModuleOptions => ({
  accessToken: {
    key: auth.jwtSecret,
    alg: auth.jwtAlg,
    issuer: auth.jwtIssuer,
    audience: auth.jwtAudience,
    ttl: toMs(auth.jwtExpiresIn),
  },
  refreshToken: {
    ttl: toMs(auth.refreshExpiresIn),
    absoluteTtl: REFRESH_FAMILY_ABSOLUTE_TTL,
  },
  session: {
    cookie: { secure: app.isHttps, sameSite: "lax" },
    absoluteTtl: SESSION_TTL,
    idleTtl: SESSION_TTL,
    trustedOrigins: [new URL(app.frontEndDomain).origin],
  },
  // With `LanxEmailVerificationHandler`. The link is `verifyEmail?token=…`.
  emailVerification: {
    url: auth.frontEndUrls.verifyEmail,
    ttl: auth.emailVerificationTtl,
    now: () => clock.now().getTime(),
  },
  // With `LanxPasswordResetHandler`. The link is `resetPassword?token=…`.
  passwordReset: {
    url: auth.frontEndUrls.resetPassword,
    ttl: auth.passwordResetTtl,
    now: () => clock.now().getTime(),
  },
  // oidc: added by 02-12, with its OidcAccountResolver.
});

/**
 * `@nestjs/authentication` with its global guard: every route needs a bearer token unless it is
 * `@Public()`. Import it before `ThrottlingModule`, so the throttler's `user` set sees
 * `request.user`.
 */
@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      globalGuard: true,
      inject: [authConfig.KEY, appConfig.KEY, Clock],
      useFactory: authenticationOptions,
    }),
    UsersModule,
    MailModule,
  ],
  controllers: [AuthController],
  providers: [
    DrizzleAuthenticationStore,
    LanxJwtProvider,
    CredentialsService,
    LanxEmailVerificationHandler,
    LanxPasswordResetHandler,
    AuthService,
    AuthEventsLogger,
  ],
})
export class AuthModule {}
