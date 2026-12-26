import express from "express";
import { pinoHttp } from "pino-http";
import { env } from "./config/env.js";
import { runHealthChecks, type HealthChecks } from "./lib/health.js";
import { logger } from "./lib/logger.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { currentUserId, requireUser } from "./middleware/session.js";
import { alertRoutes } from "./modules/alerts/alerts.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { issueEventRoutes } from "./modules/events/events.routes.js";
import { getUsage } from "./modules/ingest/daily-limit.js";
import { ingestRoutes } from "./modules/ingest/ingest.routes.js";
import { issueRoutes, projectEnvironmentRoutes, projectIssueRoutes } from "./modules/issues/issues.routes.js";
import { projectRoutes } from "./modules/projects/projects.routes.js";
import { issueStatsRoutes, projectStatsRoutes } from "./modules/stats/stats.routes.js";
import { sourceMapRoutes, sourceMapUploadRoutes } from "./modules/source-maps/source-maps.routes.js";
import { streamRoutes } from "./realtime/stream.routes.js";

export function createApp({ healthChecks }: { healthChecks: HealthChecks }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY_HOPS);
  app.use(pinoHttp({ logger }));

  app.get("/health", async (_req, res) => {
    const report = await runHealthChecks(healthChecks);
    res.status(report.status === "ok" ? 200 : 503).json(report);
  });

  app.use("/api", (_req, res, next) => {
    // Answers hold private data, which no proxy or browser may keep.
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    next();
  });

  app.use("/api/ingest", ingestRoutes);
  app.use("/api/source-maps", sourceMapUploadRoutes);

  // JSON bodies only. Together with SameSite cookies this blocks cross-site form posts.
  app.use("/api", express.json({ limit: "20kb" }));
  app.use("/api/auth", authRoutes);
  app.get("/api/usage", requireUser, async (req, res) => {
    res.json(await getUsage(currentUserId(req)));
  });
  app.use("/api/projects", requireUser, projectRoutes);
  app.use("/api/projects/:projectId/alerts", requireUser, alertRoutes);
  app.use("/api/projects/:projectId/environments", requireUser, projectEnvironmentRoutes);
  app.use("/api/projects/:projectId/issues", requireUser, projectIssueRoutes);
  app.use("/api/projects/:projectId/source-maps", requireUser, sourceMapRoutes);
  app.use("/api/projects/:projectId/stats", requireUser, projectStatsRoutes);
  app.use("/api/projects/:projectId/stream", requireUser, streamRoutes);
  app.use("/api/issues", requireUser, issueRoutes);
  app.use("/api/issues/:issueId/events", requireUser, issueEventRoutes);
  app.use("/api/issues/:issueId/stats", requireUser, issueStatsRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
