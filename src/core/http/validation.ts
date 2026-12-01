import {
  StandardSchemaValidationPipe,
  type StandardSchemaValidationPipeOptions,
} from "@nestjs/common";
import { AppException } from "@/core/errors/app-exception.js";
import { PlatformErrors } from "@/core/errors/platform-errors.js";

type Issues = Parameters<NonNullable<StandardSchemaValidationPipeOptions["exceptionFactory"]>>[0];
type PathSegment = NonNullable<Issues[number]["path"]>[number];

export interface FieldError {
  readonly path: string;
  readonly message: string;
}

const segmentKey = (segment: PathSegment) =>
  String(typeof segment === "object" ? segment.key : segment);

/** Turns schema issues into a VALIDATION_FAILED problem with one entry per field. */
export const validationExceptionFactory = (issues: Issues) => {
  const errors: FieldError[] = issues.map((issue) => ({
    path: issue.path?.map(segmentKey).join(".") ?? "",
    message: issue.message,
  }));
  return new AppException(PlatformErrors.VALIDATION_FAILED, { extensions: { errors } });
};

export const createValidationPipe = () =>
  new StandardSchemaValidationPipe({ exceptionFactory: validationExceptionFactory });
