import { Public } from "@nestjs/authentication";
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Param,
  Post,
} from "@nestjs/common";
import { ApiOkResponse } from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { PublicTokenThrottle } from "@/core/http/index.js";
import {
  type DownloadUrlResponse,
  downloadUrlResponseSchema,
} from "@/modules/files/files.schemas.js";
import { signatureEvidence } from "./contracts.controller.js";
import { toDownloadUrlResponse, toPublicContract } from "./contracts.mapper.js";
import {
  type PublicContractResponse,
  publicContractResponseSchema,
  type SignContractRequest,
  signContractRequestSchema,
} from "./contracts.schemas.js";
import { ContractsService, type PublicContract } from "./contracts.service.js";

const toResponse = ({ contract, signatures }: PublicContract): PublicContractResponse =>
  toPublicContract(contract, signatures);

@Controller("public/contracts")
@Public()
@Throttle({ default: { limit: 30, ttl: minutes(1) } })
export class PublicContractsController {
  constructor(private readonly contractsService: ContractsService) {}

  @Get(":token")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicContractResponseSchema })
  async viewContract(@Param("token") token: string): Promise<PublicContractResponse> {
    return toResponse(await this.contractsService.viewPublic(token));
  }

  @Post(":token/sign")
  @PublicTokenThrottle()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: publicContractResponseSchema })
  async signContract(
    @Param("token") token: string,
    @Body({ schema: signContractRequestSchema }) body: SignContractRequest,
    @Ip() ip: string | undefined,
    @Headers("user-agent") userAgent: string | undefined,
  ): Promise<PublicContractResponse> {
    const content = await this.contractsService.signPublic(
      token,
      body,
      signatureEvidence(ip, userAgent),
    );
    return toResponse(content);
  }

  @Post(":token/download-url")
  @PublicTokenThrottle()
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ standardSchema: downloadUrlResponseSchema })
  async createDownloadUrl(@Param("token") token: string): Promise<DownloadUrlResponse> {
    return toDownloadUrlResponse(await this.contractsService.createPublicDownloadUrl(token));
  }
}
