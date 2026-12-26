import { execSync } from "node:child_process";
import { Redis } from "ioredis";
import pg from "pg";
import type { TestProject } from "vitest/node";

/** Prepares an empty, migrated database. Refuses to touch one that is not marked as a test database. */
export default async function setup(project: TestProject) {
  const { DATABASE_URL, REDIS_URL } = project.config.env as Record<string, string>;
  if (!new URL(DATABASE_URL!).pathname.includes("test") || ["", "/", "/0"].includes(new URL(REDIS_URL!).pathname)) {
    throw new Error("Tests need a database with 'test' in its name and a Redis database other than 0");
  }

  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL }, stdio: "pipe" });

  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query('TRUNCATE "User" CASCADE');
  // Far from UTC, so that any code depending on the server's time zone fails here.
  await db.query(`ALTER DATABASE "${new URL(DATABASE_URL!).pathname.slice(1)}" SET timezone = 'Asia/Tokyo'`);
  await db.end();

  const redis = new Redis(REDIS_URL!);
  await redis.flushdb();
  await redis.quit();
}
