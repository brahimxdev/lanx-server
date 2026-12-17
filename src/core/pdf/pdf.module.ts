import { Global, Module } from "@nestjs/common";
import { PdfRenderer } from "./pdf-renderer.js";

@Global()
@Module({
  providers: [PdfRenderer],
  exports: [PdfRenderer],
})
export class PdfModule {}
