import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { runHealthChecks } from "../src/lib/health.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";

afterAll(async () => {
  await prisma.$disconnect();
  redis.disconnect();
});

describe("GET /health", () => {
  it("returns 200 when the real PostgreSQL and Redis respond", async () => {
    const app = createApp({
      healthChecks: { postgres: () => prisma.$queryRaw`SELECT 1`, redis: () => redis.ping() },
    });
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", checks: { postgres: "ok", redis: "ok" } });
  });

  it("returns 503 and names the failing service", async () => {
    const app = createApp({
      healthChecks: { postgres: async () => 1, redis: () => Promise.reject(new Error("down")) },
    });
    const res = await request(app).get("/health");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "error", checks: { postgres: "ok", redis: "error" } });
  });

  it("reports a service that never answers as failing", async () => {
    const report = await runHealthChecks({ postgres: () => new Promise(() => {}) }, 20);
    expect(report.checks.postgres).toBe("error");
  });
});
