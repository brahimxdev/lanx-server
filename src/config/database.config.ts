import { registerAs, type ConfigType } from "@nestjs/config";
import { z } from "zod";
import { parseEnv } from "./parse-env.js";

export const dbEnvSchema = z.object({
  DB_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DB_TYPE: z.enum(["postgresql", "mysql"]).default("postgresql"),
  DB_HOST: z.string().default("localhost"),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_NAME: z.string().default("lanx_db"),
  DB_USERNAME: z.string().default("root"),
  DB_PASSWORD: z.string().default("314112!!!"),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
});

export const dbConfig = registerAs("db", () => {
  const env = parseEnv(dbEnvSchema, "db");

  return {
    url: env.DB_URL,
    type: env.DB_TYPE,
    host: env.DB_HOST,
    port: env.DB_PORT,
    name: env.DB_NAME,
    username: env.DB_USERNAME,
    password: env.DB_PASSWORD,

    pool: {
      max: env.DB_POOL_MAX,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statementTimeoutMillis: 30_000,
    },
  } as const;
});

export type DbConfig = ConfigType<typeof dbConfig>;
