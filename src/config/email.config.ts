import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

const emailEnvSchema = z
  .object({
    // "resend": send through Resend's API.
    // "log":    print mail to the console instead, e.g. for local development.
    MAIL_TRANSPORT: z.enum(["resend", "log"]).default("resend"),
    RESEND_API_KEY: z.string().startsWith("re_").optional(),
    EMAIL_FROM: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email({ pattern: z.regexes.email })),
    EMAIL_FROM_NAME: z.string().trim().min(1).optional(),
  })
  .refine((env) => env.MAIL_TRANSPORT !== "resend" || env.RESEND_API_KEY !== undefined, {
    path: ["RESEND_API_KEY"],
    message: 'Required when MAIL_TRANSPORT is "resend"',
  });

export const emailConfig = registerAs("email", () => {
  const env = parseEnv(emailEnvSchema, "email");

  return {
    transport: env.MAIL_TRANSPORT,
    apiKey: env.RESEND_API_KEY,
    from: env.EMAIL_FROM_NAME
      ? { name: env.EMAIL_FROM_NAME, address: env.EMAIL_FROM }
      : env.EMAIL_FROM,
  } as const;
});

export type EmailConfig = ConfigType<typeof emailConfig>;
