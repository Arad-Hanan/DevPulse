import { Router } from "express";
import { currentUserId } from "../middleware/session.js";
import { getOwnedProject } from "../modules/projects/projects.service.js";
import { openStream } from "./live-streams.js";

/** Mounted at /api/projects/:projectId/stream, behind login. */
export const streamRoutes = Router({ mergeParams: true });

streamRoutes.get<{ projectId: string }>("/", async (req, res) => {
  const project = await getOwnedProject(currentUserId(req), req.params.projectId);
  await openStream(project.id, res);
});
