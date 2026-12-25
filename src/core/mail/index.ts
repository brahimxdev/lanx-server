export { MailModule } from "./mail.module.js";
export {
  MAIL_ATTACHMENT_LOADER,
  type MailAttachmentLoader,
  MailAttachmentNotFoundError,
} from "./mail-attachments.js";
export { formatDateOn, formatInstantIn, fromNameFor } from "./mail-format.js";
export { MailWorkerModule } from "./mail-worker.module.js";
export {
  type AccountExistsMailRequest,
  MailService,
  type PasswordResetMailRequest,
  type VerifyEmailMailRequest,
  type WelcomeMailRequest,
} from "./mail.service.js";
export { MAIL_TEMPLATES, type MailTemplateData, type MailTemplates } from "./mail-templates.js";
export type { MailWorkerModuleOptions } from "./mail-worker.module.js";
export { mailQueue, type MailQueue } from "./mail.queue.js";
