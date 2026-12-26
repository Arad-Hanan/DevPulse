import { Router } from "express";

/** Mounted at /api/projects/:projectId/issues, behind login. */
export const projectIssueRoutes = Router({ mergeParams: true });

/** Mounted at /api/issues, behind login. */
export const issueRoutes = Router();
