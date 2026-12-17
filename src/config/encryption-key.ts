import { z } from "zod";

const KEY_BYTES = 32;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const encryptionKey = z
  .string()
  .trim()
  .refine(
    (value) => BASE64.test(value) && Buffer.from(value, "base64").length === KEY_BYTES,
    "Must be 32 bytes, base64 (openssl rand -base64 32)",
  )
  .transform((value) => Buffer.from(value, "base64"));
