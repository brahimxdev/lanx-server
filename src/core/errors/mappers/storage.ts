import {
  StorageBodyLengthError,
  StorageFileNotFoundError,
  StorageInvalidKeyError,
  StorageKeyConflictError,
  StorageServiceError,
  StorageSignedUrlError,
} from "@nestjs/storage";
import { PlatformErrors } from "../platform-errors.js";
import { type ErrorMapper, RETRY_LATER } from "./error-mapping.js";

export const mapStorageError: ErrorMapper = (exception) => {
  if (exception instanceof StorageServiceError) {
    return { error: PlatformErrors.SERVICE_UNAVAILABLE, headers: RETRY_LATER };
  }
  if (exception instanceof StorageFileNotFoundError) return { error: PlatformErrors.NOT_FOUND };
  if (exception instanceof StorageInvalidKeyError) return { error: PlatformErrors.BAD_REQUEST };
  if (exception instanceof StorageBodyLengthError) return { error: PlatformErrors.BAD_REQUEST };
  if (exception instanceof StorageKeyConflictError) return { error: PlatformErrors.CONFLICT };
  if (exception instanceof StorageSignedUrlError) return { error: PlatformErrors.FORBIDDEN };
  return undefined;
};
