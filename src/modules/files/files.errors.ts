import { defineModuleErrors } from "@/core/errors/index.js";

export const FilesErrors = defineModuleErrors("FILE", {
  FILE_TYPE_NOT_ALLOWED: {
    status: 415,
    title: "File type not allowed",
    detail: "This file type is not accepted here.",
  },
  FILE_TOO_LARGE: {
    status: 413,
    title: "File too large",
    detail: "The file is larger than allowed.",
  },
  FILE_UPLOAD_NOT_FOUND: {
    status: 404,
    title: "Upload not found",
    detail: "The upload does not exist or has expired. Start a new upload.",
  },
});
