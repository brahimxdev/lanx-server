import { Authenticate } from "@nestjs/authentication";
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse } from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { CurrentOwner } from "@/core/http/index.js";
import { toOnboardingLinkResponse, toPaymentAccountResponse } from "./payment-accounts.mapper.js";
import { PaymentAccountsService } from "./payment-accounts.service.js";
import {
  type DashboardLinkResponse,
  dashboardLinkResponseSchema,
  type OnboardingLinkResponse,
  onboardingLinkResponseSchema,
  type PaymentAccountResponse,
  paymentAccountResponseSchema,
  type StartOnboardingRequest,
  startOnboardingRequestSchema,
} from "./payments.schemas.js";

@Controller("payments/account")
@ApiBearerAuth("access-token")
export class PaymentAccountsController {
  constructor(private readonly paymentAccountsService: PaymentAccountsService) {}

  @Get()
  @ApiOkResponse({ standardSchema: paymentAccountResponseSchema })
  async getPaymentAccount(@CurrentOwner() ownerId: string): Promise<PaymentAccountResponse> {
    return toPaymentAccountResponse(await this.paymentAccountsService.get(ownerId));
  }

  @Post("onboarding")
  @Authenticate({ verifiedEmail: true })
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: onboardingLinkResponseSchema })
  async startOnboarding(
    @CurrentOwner() ownerId: string,
    @Body({ schema: startOnboardingRequestSchema }) body: StartOnboardingRequest,
  ): Promise<OnboardingLinkResponse> {
    return toOnboardingLinkResponse(
      await this.paymentAccountsService.startOnboarding(ownerId, body),
    );
  }

  @Post("refresh")
  @Throttle({ user: { limit: 10, ttl: minutes(1) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: paymentAccountResponseSchema })
  async refreshPaymentAccount(@CurrentOwner() ownerId: string): Promise<PaymentAccountResponse> {
    return toPaymentAccountResponse(await this.paymentAccountsService.refresh(ownerId));
  }

  @Post("dashboard-link")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: dashboardLinkResponseSchema })
  async createDashboardLink(@CurrentOwner() ownerId: string): Promise<DashboardLinkResponse> {
    const { url } = await this.paymentAccountsService.createDashboardLink(ownerId);
    return { url };
  }
}
