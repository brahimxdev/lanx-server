import { Body, Controller, HttpCode, HttpStatus, Post } from "@nestjs/common";
import {
  completeUploadSchema,
  createUploadSchema,
  type CompleteUploadDto,
  type CreateUploadDto,
} from "./files.schemas.js";
import { FilesService } from "./files.service.js";

@Controller("files")
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post("uploads")
  createUpload(@Body({ schema: createUploadSchema }) dto: CreateUploadDto) {
    return this.filesService.createUpload(dto);
  }

  @Post("uploads/complete")
  @HttpCode(HttpStatus.OK)
  completeUpload(@Body({ schema: completeUploadSchema }) dto: CompleteUploadDto) {
    return this.filesService.completeUpload(dto);
  }
}
