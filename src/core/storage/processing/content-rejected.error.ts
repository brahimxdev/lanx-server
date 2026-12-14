export type ContentRejection = "image_too_large" | "corrupt" | "pdf_encrypted";

// Retrying can't help: the content will never pass the check.
export class ContentRejectedError extends Error {
  constructor(
    readonly reason: ContentRejection,
    options?: ErrorOptions,
  ) {
    super(`File content rejected: ${reason}`, options);
    this.name = ContentRejectedError.name;
  }
}
