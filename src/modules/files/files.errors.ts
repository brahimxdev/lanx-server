import { defineModuleErrors } from "@/core/errors/index.js";


export const FilesErrors = defineModuleErrors("FILE", {
  FILE_PURPOSE_NOT_UPLOADABLE: {
    status: 422,
    title: "Purpose not uploadable",
    detail: "Files with this purpose are created by the system and can't be uploaded.",
  },
  FILE_TYPE_NOT_ALLOWED: {
    status: 422,
    title: "File type not allowed",
    detail: "This file type isn't allowed for this purpose.",
  },
  FILE_TOO_LARGE: {
    status: 422,
    title: "File too large",
    detail: "The file is larger than this purpose allows.",
  },
  FILE_QUOTA_EXCEEDED: {
    status: 422,
    title: "Storage quota exceeded",
    detail: "This upload would exceed your storage quota.",
  },
  FILE_TOO_MANY_PENDING: {
    status: 429,
    title: "Too many pending uploads",
    detail: "Finish or abandon your current uploads before starting more.",
  },
  FILE_UPLOAD_MISSING: {
    status: 409,
    title: "Upload missing",
    detail: "No uploaded file was found. Upload the file before completing it.",
  },
  FILE_UPLOAD_MISMATCH: {
    status: 422,
    title: "Upload mismatch",
    detail: "The uploaded file's size or type differs from what was declared.",
  },
  FILE_UPLOAD_EXPIRED: {
    status: 410,
    title: "Upload expired",
    detail: "The upload window has passed. Start a new upload.",
  },
  FILE_INVALID_STATE: {
    status: 409,
    title: "Invalid file state",
    detail: "This action isn't allowed in the file's current status.",
  },
  FILE_NOT_READY: {
    status: 409,
    title: "File not ready",
    detail: "The file is still being processed.",
  },
  FILE_IS_PUBLIC: {
    status: 409,
    title: "File is public",
    detail: "Public files don't need a signed URL. Use the file's url instead.",
  },
  FILE_ATTACHED: {
    status: 409,
    title: "File attached",
    detail: "The file is attached to a record. Remove it from that record instead.",
  },
  FILE_ALREADY_ATTACHED: {
    status: 409,
    title: "File already attached",
    detail: "The file is already attached to another record.",
  },
  FILE_PURPOSE_MISMATCH: {
    status: 422,
    title: "File purpose mismatch",
    detail: "The file was uploaded for a different purpose.",
  },
});
