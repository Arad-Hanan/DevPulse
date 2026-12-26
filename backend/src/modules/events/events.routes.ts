import { Router } from "express";

/** Mounted at /api/issues/:issueId/events, behind login. */
export const issueEventRoutes = Router({ mergeParams: true });
