export class PdfRenderTimeoutError extends Error {
  constructor(timeoutMs: number, options?: ErrorOptions) {
    super(`PDF render took longer than ${timeoutMs} ms`, options);
    this.name = "PdfRenderTimeoutError";
  }
}

export class PdfRendererUnavailableError extends Error {
  constructor(executablePath: string, options?: ErrorOptions) {
    super(`Chromium could not be launched from PDF_CHROMIUM_PATH "${executablePath}"`, options);
    this.name = "PdfRendererUnavailableError";
  }
}
