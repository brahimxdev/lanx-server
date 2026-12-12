import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import { Idempotent } from "@nestjs/idempotency";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
} from "@nestjs/swagger";
import { minutes, Throttle } from "@nestjs/throttler";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { FilesMapper } from "./files.mapper.js";
import {
  type CreateUploadRequest,
  type CreateUploadResponse,
  createUploadRequestSchema,
  createUploadResponseSchema,
  type DownloadUrlRequest,
  type DownloadUrlResponse,
  downloadUrlRequestSchema,
  downloadUrlResponseSchema,
  type FileResponse,
  fileResponseSchema,
} from "./files.schemas.js";
import { FilesService } from "./files.service.js";

@Controller("files")
@ApiBearerAuth()
export class FilesController {
  constructor(
    private readonly filesService: FilesService,
    private readonly filesMapper: FilesMapper,
  ) {}

  @Post("uploads")
  @Throttle({ user: { limit: 30, ttl: minutes(1) } })
  // Optional key: replays the 201 for a retry with the same key and body (02-03).
  @Idempotent()
  @ApiCreatedResponse({ standardSchema: createUploadResponseSchema })
  async createUpload(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createUploadRequestSchema }) body: CreateUploadRequest,
  ): Promise<CreateUploadResponse> {
    const created = await this.filesService.createUpload(ownerId, body);
    return this.filesMapper.toCreateUploadResponse(created);
  }

  @Post(":id/complete")
  @Throttle({ user: { limit: 60, ttl: minutes(1) } })
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: fileResponseSchema })
  async completeUpload(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<FileResponse> {
    const file = await this.filesService.completeUpload(ownerId, fileId);
    return this.filesMapper.toFileResponse(file);
  }

  @Get(":id")
  @ApiOkResponse({ standardSchema: fileResponseSchema })
  async getFile(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<FileResponse> {
    const file = await this.filesService.getFile(ownerId, fileId);
    return this.filesMapper.toFileResponse(file);
  }

  @Post(":id/download-url")
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: downloadUrlResponseSchema })
  async createDownloadUrl(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
    @Body({ schema: downloadUrlRequestSchema }) body: DownloadUrlRequest,
  ): Promise<DownloadUrlResponse> {
    const download = await this.filesService.createDownloadUrl(ownerId, fileId, body);
    return this.filesMapper.toDownloadUrlResponse(download);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async deleteFile(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<void> {
    await this.filesService.deleteFile(ownerId, fileId);
  }
}
