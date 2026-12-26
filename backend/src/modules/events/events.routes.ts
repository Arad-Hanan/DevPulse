import { pageQuerySchema } from "@devpulse/shared";
import { Router } from "express";
import { currentUserId } from "../../middleware/session.js";
import { listEvents } from "./events.service.js";

/** Mounted at /api/issues/:issueId/events, behind login. */
export const issueEventRoutes = Router({ mergeParams: true });

issueEventRoutes.get<{ issueId: string }>("/", async (req, res) => {
  res.json(await listEvents(currentUserId(req), req.params.issueId, pageQuerySchema.parse(req.query)));
});
