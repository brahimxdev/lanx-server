import { Public } from "@nestjs/authentication";
import { Controller, Get, Header, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import { ApiOkResponse } from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { PublicTokenThrottle, publicTokenTracker } from "@/core/http/index.js";
import { toCheckoutResponse, toPaymentOptionsResponse } from "./payment-checkouts.mapper.js";
import { PaymentCheckoutsService } from "./payment-checkouts.service.js";
import {
  type CheckoutResponse,
  checkoutResponseSchema,
  type PaymentOptionsResponse,
  paymentOptionsResponseSchema,
} from "./payments.schemas.js";

@Controller("public/invoices")
@Public()
@Throttle({ default: { limit: 30, ttl: minutes(1) } })
export class PublicPaymentsController {
  constructor(private readonly paymentCheckoutsService: PaymentCheckoutsService) {}

  @Get(":token/payment-options")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: paymentOptionsResponseSchema })
  async getPaymentOptions(@Param("token") token: string): Promise<PaymentOptionsResponse> {
    return toPaymentOptionsResponse(await this.paymentCheckoutsService.options(token));
  }

  @Post(":token/checkout")
  @PublicTokenThrottle()
  // The scope is stored, so it is the token's hash, never the token.
  @Idempotent({ required: true, scope: publicTokenTracker })
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: checkoutResponseSchema })
  async startCheckout(@Param("token") token: string): Promise<CheckoutResponse> {
    return toCheckoutResponse(await this.paymentCheckoutsService.start(token));
  }
}
