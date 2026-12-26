import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "../config/env.js";
import { PrismaClient } from "../generated/prisma/client.js";

export const MAX_CONNECTIONS = 20;

export const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 5_000,
    // For each process. PostgreSQL allows 100 in total by default.
    max: MAX_CONNECTIONS,
    // Prisma reads and writes times without an offset, so any other session time zone would shift them.
    options: "-c TimeZone=UTC",
  }),
});
