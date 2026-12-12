import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from "@nestjs/common";
import { CurrentOwner, uuid } from "@/core/http/index.js";
import { FilesMapper } from "./files.mapper.js";
import {
  type CreateUploadRequest,
  type CreateUploadResponse,
  createUploadRequestSchema,
  type DownloadUrlRequest,
  type DownloadUrlResponse,
  downloadUrlRequestSchema,
  type FileResponse,
} from "./files.schemas.js";
import { FilesService } from "./files.service.js";

@Controller("files")
export class FilesController {
  constructor(
    private readonly filesService: FilesService,
    private readonly filesMapper: FilesMapper,
  ) {}

  @Post("uploads")
  async createUpload(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createUploadRequestSchema }) body: CreateUploadRequest,
  ): Promise<CreateUploadResponse> {
    const created = await this.filesService.createUpload(ownerId, body);
    return this.filesMapper.toCreateUploadResponse(created);
  }

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  async completeUpload(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<FileResponse> {
    const file = await this.filesService.completeUpload(ownerId, fileId);
    return this.filesMapper.toFileResponse(file);
  }

  @Get(":id")
  async getFile(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<FileResponse> {
    const file = await this.filesService.getFile(ownerId, fileId);
    return this.filesMapper.toFileResponse(file);
  }

  @Post(":id/download-url")
  @HttpCode(HttpStatus.OK)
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
  async deleteFile(
    @CurrentOwner() ownerId: string,
    @Param("id", { schema: uuid }) fileId: string,
  ): Promise<void> {
    await this.filesService.deleteFile(ownerId, fileId);
  }
}
