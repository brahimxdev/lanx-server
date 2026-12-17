import { Authenticate } from "@nestjs/authentication";
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Patch,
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
import { normalizeIp } from "@nestjs/throttler";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import {
  toActivityListResponse,
  toContractListResponse,
  toContractResponse,
} from "./contracts.mapper.js";
import {
  type ActivityListResponse,
  type ActivityQuery,
  activityListResponseSchema,
  activityQuerySchema,
  type ContractResponse,
  contractResponseSchema,
  type CreateContractRequest,
  createContractRequestSchema,
  type ListContractsQuery,
  type ListContractsResponse,
  listContractsQuerySchema,
  listContractsResponseSchema,
  type SendContractRequest,
  sendContractRequestSchema,
  type UpdateContractRequest,
  updateContractRequestSchema,
  type VoidContractRequest,
  voidContractRequestSchema,
} from "./contracts.schemas.js";
import { ContractsService, type SignatureEvidence } from "./contracts.service.js";

const USER_AGENT_MAX_LENGTH = 512;

export const signatureEvidence = (
  ip: string | undefined,
  userAgent: string | undefined,
): SignatureEvidence => ({
  ip: ip ? normalizeIp(ip) || null : null,
  userAgent: userAgent ? userAgent.slice(0, USER_AGENT_MAX_LENGTH) : null,
});

@Controller("contracts")
@ApiBearerAuth("access-token")
export class ContractsController {
  constructor(private readonly contractsService: ContractsService) {}

  @Post()
  @Idempotent()
  @ApiCreatedResponse({ standardSchema: contractResponseSchema })
  async createContract(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createContractRequestSchema }) body: CreateContractRequest,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.create(ownerId, body);
    return toContractResponse(detail);
  }

  @Get()
  @ApiOkResponse({ standardSchema: listContractsResponseSchema })
  async listContracts(
    @CurrentOwner() ownerId: string,
    @Query({ schema: listContractsQuerySchema }) query: ListContractsQuery,
  ): Promise<ListContractsResponse> {
    const page = await this.contractsService.list(ownerId, query);
    return toContractListResponse(page);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async getContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.get(ownerId, contractId);
    return toContractResponse(detail);
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async updateContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
    @Body({ schema: updateContractRequestSchema }) body: UpdateContractRequest,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.update(ownerId, contractId, body);
    return toContractResponse(detail);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
  ): Promise<void> {
    await this.contractsService.delete(ownerId, contractId);
  }

  @Post(":id/send")
  @Authenticate({ verifiedEmail: true })
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async sendContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
    @Body({ schema: sendContractRequestSchema }) body: SendContractRequest,
    @Ip() ip: string | undefined,
    @Headers("user-agent") userAgent: string | undefined,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.send(
      ownerId,
      contractId,
      body,
      signatureEvidence(ip, userAgent),
    );
    return toContractResponse(detail);
  }

  @Post(":id/revise")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async reviseContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.revise(ownerId, contractId);
    return toContractResponse(detail);
  }

  @Post(":id/void")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async voidContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
    @Body({ schema: voidContractRequestSchema }) body: VoidContractRequest,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.voidContract(ownerId, contractId, body);
    return toContractResponse(detail);
  }

  @Get(":id/activity")
  @ApiOkResponse({ standardSchema: activityListResponseSchema })
  async listContractActivity(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
    @Query({ schema: activityQuerySchema }) query: ActivityQuery,
  ): Promise<ActivityListResponse> {
    const page = await this.contractsService.activity(ownerId, contractId, query);
    return toActivityListResponse(page);
  }
}
