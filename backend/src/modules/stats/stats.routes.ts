import { statsQuerySchema } from "@devpulse/shared";
import { Router } from "express";
import { currentUserId } from "../../middleware/session.js";
import { getIssueStats, getProjectStats } from "./stats.service.js";

/** Mounted at /api/projects/:projectId/stats, behind login. */
export const projectStatsRoutes = Router({ mergeParams: true });

projectStatsRoutes.get<{ projectId: string }>("/", async (req, res) => {
  res.json(await getProjectStats(currentUserId(req), req.params.projectId, statsQuerySchema.parse(req.query)));
});

/** Mounted at /api/issues/:issueId/stats, behind login. */
export const issueStatsRoutes = Router({ mergeParams: true });

issueStatsRoutes.get<{ issueId: string }>("/", async (req, res) => {
  res.json(await getIssueStats(currentUserId(req), req.params.issueId, statsQuerySchema.parse(req.query)));
});
