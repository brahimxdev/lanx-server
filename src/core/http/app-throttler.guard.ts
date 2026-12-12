import { type ExecutionContext, Injectable } from "@nestjs/common";
import { ThrottlerGuard, type ThrottlerLimitDetail } from "@nestjs/throttler";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const { res } = this.getRequestResponse(context);
    this.setResponseHeader(res, "Retry-After", Math.max(1, detail.timeToBlockExpire));
    throw new AppException(PlatformErrors.TOO_MANY_REQUESTS);
  }
}
