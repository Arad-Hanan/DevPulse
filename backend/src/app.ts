import express from "express";
import { pinoHttp } from "pino-http";
import { runHealthChecks, type HealthChecks } from "./lib/health.js";
import { logger } from "./lib/logger.js";

export function createApp({ healthChecks }: { healthChecks: HealthChecks }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(pinoHttp({ logger }));

  app.get("/health", async (_req, res) => {
    const report = await runHealthChecks(healthChecks);
    res.status(report.status === "ok" ? 200 : 503).json(report);
  });

  return app;
}
