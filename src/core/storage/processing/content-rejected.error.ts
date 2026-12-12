export type ContentRejection = "image_too_large" | "corrupt" | "pdf_encrypted";

/** The file's content failed a check and never will pass it: retrying can't help. */
export class ContentRejectedError extends Error {
  constructor(
    readonly reason: ContentRejection,
    options?: ErrorOptions,
  ) {
    super(`File content rejected: ${reason}`, options);
    this.name = ContentRejectedError.name;
  }
}
