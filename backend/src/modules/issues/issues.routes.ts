import { issueListQuerySchema, updateIssueSchema } from "@devpulse/shared";
import { Router } from "express";
import { currentUserId } from "../../middleware/session.js";
import { getOwnedIssue, listEnvironments, listIssues, updateIssueStatus } from "./issues.service.js";

/** Mounted at /api/projects/:projectId/issues, behind login. */
export const projectIssueRoutes = Router({ mergeParams: true });

projectIssueRoutes.get<{ projectId: string }>("/", async (req, res) => {
  res.json(await listIssues(currentUserId(req), req.params.projectId, issueListQuerySchema.parse(req.query)));
});

/** Mounted at /api/projects/:projectId/environments, behind login. */
export const projectEnvironmentRoutes = Router({ mergeParams: true });

projectEnvironmentRoutes.get<{ projectId: string }>("/", async (req, res) => {
  res.json(await listEnvironments(currentUserId(req), req.params.projectId));
});

/** Mounted at /api/issues, behind login. */
export const issueRoutes = Router();

issueRoutes.get("/:issueId", async (req, res) => {
  res.json(await getOwnedIssue(currentUserId(req), req.params.issueId));
});

issueRoutes.patch("/:issueId", async (req, res) => {
  const { status } = updateIssueSchema.parse(req.body);
  res.json(await updateIssueStatus(currentUserId(req), req.params.issueId, status));
});
