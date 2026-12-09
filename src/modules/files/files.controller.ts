import { Body, Controller, Post } from "@nestjs/common";
import { CurrentOwner } from "@/core/http/index.js";
import { FilesMapper } from "./files.mapper.js";
import {
  type CreateUploadRequest,
  type CreateUploadResponse,
  createUploadRequestSchema,
} from "./files.schemas.js";
import { FilesService } from "./files.service.js";

@Controller("files")
export class FilesController {
  constructor(
    private readonly files: FilesService,
    private readonly mapper: FilesMapper,
  ) {}

  @Post("uploads")
  async createUpload(
    @CurrentOwner() ownerId: string,
    @Body({ schema: createUploadRequestSchema }) body: CreateUploadRequest,
  ): Promise<CreateUploadResponse> {
    const created = await this.files.createUpload(ownerId, body);
    return this.mapper.toCreateUploadResponse(created);
  }
}
