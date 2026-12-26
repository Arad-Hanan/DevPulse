import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // How many proxies stand in front of the API. Only the addresses that these add to X-Forwarded-For are believed.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  INGEST_DAILY_MB: z.coerce.number().positive().default(200),
  ALLOW_REGISTRATION: z.stringbool().default(true),
  DASHBOARD_URL: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .transform((url) => url.replace(/\/+$/, ""))
    .optional(),
  // Off when NODE_ENV is missing, because a server without it may well be a public one.
  ALERTS_ALLOW_PRIVATE_ADDRESSES: z.stringbool().default(["development", "test"].includes(process.env.NODE_ENV ?? "")),
});

const result = schema.safeParse(process.env);
if (!result.success) {
  throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
}

export const env = result.data;
