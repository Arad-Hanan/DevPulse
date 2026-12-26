import express from "express";
import { pinoHttp } from "pino-http";
import { runHealthChecks, type HealthChecks } from "./lib/health.js";
import { logger } from "./lib/logger.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { requireUser } from "./middleware/session.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { projectRoutes } from "./modules/projects/projects.routes.js";

export function createApp({ healthChecks }: { healthChecks: HealthChecks }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(pinoHttp({ logger }));

  app.get("/health", async (_req, res) => {
    const report = await runHealthChecks(healthChecks);
    res.status(report.status === "ok" ? 200 : 503).json(report);
  });

  // JSON bodies only. Together with SameSite cookies this blocks cross-site form posts.
  app.use("/api", express.json({ limit: "20kb" }));
  app.use("/api/auth", authRoutes);
  app.use("/api/projects", requireUser, projectRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
