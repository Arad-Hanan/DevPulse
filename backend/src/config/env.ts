import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  DASHBOARD_URL: z
    .url({ protocol: /^https?$/ })
    .max(500)
    .transform((url) => url.replace(/\/+$/, ""))
    .optional(),
  ALERTS_ALLOW_PRIVATE_ADDRESSES: z.stringbool().default(process.env.NODE_ENV !== "production"),
});

const result = schema.safeParse(process.env);
if (!result.success) {
  throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
}

export const env = result.data;
