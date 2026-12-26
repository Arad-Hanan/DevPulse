import { Router } from "express";

/** Mounted at /api/projects/:projectId/alerts, behind login. */
export const alertRoutes = Router({ mergeParams: true });
