import { Public } from "@nestjs/authentication";
import { Controller, Get, Header, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { PublicTokenThrottle } from "@/core/http/index.js";
import {
  type DownloadUrlResponse,
  downloadUrlResponseSchema,
} from "@/modules/files/files.schemas.js";
import { toDownloadUrlResponse, toPublicInvoice } from "./invoices.mapper.js";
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

  @Post(":token/download-url")
  @PublicTokenThrottle()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: downloadUrlResponseSchema })
  async createDownloadUrl(@Param("token") token: string): Promise<DownloadUrlResponse> {
    return toDownloadUrlResponse(await this.invoicesService.createPublicDownloadUrl(token));
  }
}
