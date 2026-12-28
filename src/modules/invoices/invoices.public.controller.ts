import { Public } from "@nestjs/authentication";
import { Controller, Get, Header, Param } from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { toPublicInvoice } from "./invoices.mapper.js";
import { type PublicInvoiceResponse, publicInvoiceResponseSchema } from "./invoices.schemas.js";
import { InvoicesService } from "./invoices.service.js";

@Controller("public/invoices")
@Public()
@Throttle({ default: { limit: 30, ttl: minutes(1) } })
export class PublicInvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get(":token")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicInvoiceResponseSchema })
  async viewInvoice(@Param("token") token: string): Promise<PublicInvoiceResponse> {
    return toPublicInvoice(await this.invoicesService.viewPublic(token));
  }
}
