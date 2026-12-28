import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { toPaymentListResponse, toRecordPaymentResponse } from "./payments.mapper.js";
import {
  type ListPaymentsQuery,
  type ListPaymentsResponse,
  listPaymentsQuerySchema,
  listPaymentsResponseSchema,
  type RecordPaymentRequest,
  type RecordPaymentResponse,
  recordPaymentRequestSchema,
  recordPaymentResponseSchema,
} from "./payments.schemas.js";
import { PaymentsService } from "./payments.service.js";

@Controller("invoices/:id/payments")
@ApiBearerAuth("access-token")
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post()
  @Idempotent({ required: true })
  @ApiCreatedResponse({ standardSchema: recordPaymentResponseSchema })
  async recordPayment(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Body({ schema: recordPaymentRequestSchema }) body: RecordPaymentRequest,
  ): Promise<RecordPaymentResponse> {
    const recorded = await this.paymentsService.record(ownerId, invoiceId, body);
    return toRecordPaymentResponse(recorded);
  }

  @Get()
  @ApiOkResponse({ standardSchema: listPaymentsResponseSchema })
  async listPayments(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Query({ schema: listPaymentsQuerySchema }) query: ListPaymentsQuery,
  ): Promise<ListPaymentsResponse> {
    const page = await this.paymentsService.list(ownerId, invoiceId, query);
    return toPaymentListResponse(page);
  }

  @Delete(":paymentId")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async removePayment(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) invoiceId: string,
    @Param("paymentId", { schema: uuid }) paymentId: string,
  ): Promise<void> {
    await this.paymentsService.remove(ownerId, invoiceId, paymentId);
  }
}
