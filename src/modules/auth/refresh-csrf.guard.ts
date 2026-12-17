import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { authConfig, type AuthConfig } from "@/config/index.js";
import { AppException } from "@/core/errors/index.js";
import { AuthErrors } from "./auth.errors.js";

interface RequestWithHeaders {
  headers: Record<string, string | string[] | undefined>;
}

// A custom header can't be sent cross-site without a CORS preflight, which only FRONTEND_DOMAIN passes with credentials.
@Injectable()
export class RefreshCsrfGuard implements CanActivate {
  constructor(@Inject(authConfig.KEY) private readonly auth: AuthConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const { name, value } = this.auth.refreshCsrfHeader;
    const sent = context.switchToHttp().getRequest<RequestWithHeaders>().headers[name];
    if (sent !== value) throw new AppException(AuthErrors.AUTH_CSRF_HEADER_REQUIRED);
    return true;
  }
}
