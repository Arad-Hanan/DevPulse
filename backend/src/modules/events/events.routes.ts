import { pageQuerySchema } from "@devpulse/shared";
import { Router } from "express";
import { rateLimit } from "../../middleware/rate-limit.js";
import { currentUserId } from "../../middleware/session.js";
import { translateEvent } from "../source-maps/translate.js";
import { listEvents } from "./events.service.js";

/** Mounted at /api/issues/:issueId/events, behind login. */
export const issueEventRoutes = Router({ mergeParams: true });

issueEventRoutes.get<{ issueId: string }>("/", async (req, res) => {
  res.json(await listEvents(currentUserId(req), req.params.issueId, pageQuerySchema.parse(req.query)));
});

// Limited, because each call can take a large source map to read.
const stackLimit = rateLimit({ name: "event-stack", limit: 60, windowSeconds: 60, key: currentUserId });

issueEventRoutes.get<{ issueId: string; eventId: string }>("/:eventId/stack", stackLimit, async (req, res) => {
  res.json(await translateEvent(currentUserId(req), req.params.issueId, req.params.eventId));
});
