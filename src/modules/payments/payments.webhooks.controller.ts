import { Public } from "@nestjs/authentication";
import { Controller, HttpCode, HttpStatus, Post } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { IncomingWebhook, VerifyWebhook } from "@nestjs/webhooks";
import { PaymentsWebhooksService } from "./payments-webhooks.service.js";

@Public()
@SkipThrottle()
@ApiExcludeController()
@Controller("webhooks/bachs")
export class PaymentsWebhooksController {
  constructor(private readonly paymentsWebhooksService: PaymentsWebhooksService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @VerifyWebhook("bachs")
  async receive(@IncomingWebhook() webhook: IncomingWebhook): Promise<void> {
    await this.paymentsWebhooksService.receive(webhook.id, webhook.payload);
  }
}
