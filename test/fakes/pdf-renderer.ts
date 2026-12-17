import type { RenderPdfOptions, SafeHtml } from "@/core/pdf/index.js";

export const FAKE_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

export class FakePdfRenderer {
  readonly rendered: string[] = [];

  render(html: string | SafeHtml, _options?: RenderPdfOptions): Promise<Buffer> {
    this.rendered.push(String(html));
    return Promise.resolve(Buffer.from(FAKE_PDF));
  }
}
