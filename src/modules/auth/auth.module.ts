import { Module } from "@nestjs/common";
import {
  AuthenticationModule,
  type AuthenticationModuleOptions,
  github,
  google,
  type OidcProviderConfig,
} from "@nestjs/authentication";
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
import { LanxSessionProvider } from "./lanx-session.provider.js";
import { LanxOidcAccountResolver } from "./oidc-account.resolver.js";
import { OidcController } from "./oidc.controller.js";
import { oidcCompletePath, OidcSignInService } from "./oidc-sign-in.service.js";
import { LanxPasswordResetHandler } from "./password-reset.handler.js";
import { CredentialsService } from "./users-credentials.adapter.js";

const REFRESH_FAMILY_ABSOLUTE_TTL = "90d";
const SESSION_TTL = "10m";

// An unconfigured provider answers 404 on login.
const oidcProviders = (auth: AuthConfig): Record<string, OidcProviderConfig> => ({
  ...(auth.oidc.google && { google: google(auth.oidc.google) }),
  ...(auth.oidc.github && { github: github(auth.oidc.github) }),
});

export const authenticationOptions = (
  auth: AuthConfig,
  app: AppConfig,
  clock: Clock,
): AuthenticationModuleOptions => {
  const now = () => clock.now().getTime();
  return {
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
      now,
    },
    emailVerification: {
      url: auth.frontEndUrls.verifyEmail,
      ttl: auth.emailVerificationTtl,
      now,
    },
    passwordReset: {
      url: auth.frontEndUrls.resetPassword,
      ttl: auth.passwordResetTtl,
      now,
    },
    // Providers accept a plain-http callback on localhost only.
    oidc: {
      callbackUrl: `${new URL(app.apiDomain).origin}/api/${app.apiVersion}/auth/oidc/:provider/callback`,
      providers: oidcProviders(auth),
      redirectAfterLogin: oidcCompletePath(app),
      cookie: { secure: app.isHttps },
      now,
    },
  };
};

// Import before ThrottlingModule, so the throttler's user set sees request.user.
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
  controllers: [AuthController, OidcController],
  providers: [
    DrizzleAuthenticationStore,
    LanxJwtProvider,
    LanxSessionProvider,
    LanxOidcAccountResolver,
    OidcSignInService,
    CredentialsService,
    LanxEmailVerificationHandler,
    LanxPasswordResetHandler,
    AuthService,
    AuthEventsLogger,
  ],
})
export class AuthModule {}
