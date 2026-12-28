import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { Authenticate } from "@nestjs/authentication";
import { Idempotent } from "@nestjs/idempotency";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import {
  toActivityListResponse,
  toInvoiceListResponse,
  toInvoiceResponse,
} from "./invoices.mapper.js";
import {
  type ActivityListResponse,
  type ActivityQuery,
  activityListResponseSchema,
  activityQuerySchema,
  type CreateInvoiceRequest,
  createInvoiceRequestSchema,
  type InvoiceResponse,
  invoiceResponseSchema,
  type ListInvoicesQuery,
  type ListInvoicesResponse,
  listInvoicesQuerySchema,
  listInvoicesResponseSchema,
  type UpdateInvoiceRequest,
  updateInvoiceRequestSchema,
  type VoidInvoiceRequest,
  voidInvoiceRequestSchema,
} from "./invoices.schemas.js";
import { InvoicesService } from "./invoices.service.js";

@Controller("invoices")
@ApiBearerAuth("access-token")
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Post()
  @Idempotent({ required: true })
  @ApiCreatedResponse({ standardSchema: invoiceResponseSchema })
  async createInvoice(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createInvoiceRequestSchema }) body: CreateInvoiceRequest,
  ): Promise<InvoiceResponse> {
    const detail = await this.invoicesService.create(ownerId, body);
    return toInvoiceResponse(detail);
  }

  @Get()
  @ApiOkResponse({ standardSchema: listInvoicesResponseSchema })
  async listInvoices(
    @CurrentOwner() ownerId: string,
    @Query({ schema: listInvoicesQuerySchema }) query: ListInvoicesQuery,
  ): Promise<ListInvoicesResponse> {
    const page = await this.invoicesService.list(ownerId, query);
    return toInvoiceListResponse(page);
  }

  @Get(":id/activity")
  @ApiOkResponse({ standardSchema: activityListResponseSchema })
  async listInvoiceActivity(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Query({ schema: activityQuerySchema }) query: ActivityQuery,
  ): Promise<ActivityListResponse> {
    const page = await this.invoicesService.activity(ownerId, invoiceId, query);
    return toActivityListResponse(page);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: invoiceResponseSchema })
  async getInvoice(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
  ): Promise<InvoiceResponse> {
    const detail = await this.invoicesService.get(ownerId, invoiceId);
    return toInvoiceResponse(detail);
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: invoiceResponseSchema })
  async updateInvoice(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Body({ schema: updateInvoiceRequestSchema }) body: UpdateInvoiceRequest,
  ): Promise<InvoiceResponse> {
    const detail = await this.invoicesService.update(ownerId, invoiceId, body);
    return toInvoiceResponse(detail);
  }

  @Post(":id/send")
  @Authenticate({ verifiedEmail: true })
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: invoiceResponseSchema })
  async sendInvoice(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
  ): Promise<InvoiceResponse> {
    const detail = await this.invoicesService.send(ownerId, invoiceId);
    return toInvoiceResponse(detail);
  }

  @Post(":id/void")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: invoiceResponseSchema })
  async voidInvoice(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Body({ schema: voidInvoiceRequestSchema }) body: VoidInvoiceRequest,
  ): Promise<InvoiceResponse> {
    const detail = await this.invoicesService.voidInvoice(ownerId, invoiceId, body);
    return toInvoiceResponse(detail);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteInvoice(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
  ): Promise<void> {
    await this.invoicesService.delete(ownerId, invoiceId);
  }
}
