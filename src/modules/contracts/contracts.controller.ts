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
  type UpdateContractRequest,
  updateContractRequestSchema,
} from "./contracts.schemas.js";
import { ContractsService } from "./contracts.service.js";

const NO_LINK = { publicUrl: null };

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
    return toContractResponse(detail, NO_LINK);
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
    return toContractResponse(detail, NO_LINK);
  }

  @Patch(":id")
  @ApiOkResponse({ standardSchema: contractResponseSchema })
  async updateContract(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) contractId: string,
    @Body({ schema: updateContractRequestSchema }) body: UpdateContractRequest,
  ): Promise<ContractResponse> {
    const detail = await this.contractsService.update(ownerId, contractId, body);
    return toContractResponse(detail, NO_LINK);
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
