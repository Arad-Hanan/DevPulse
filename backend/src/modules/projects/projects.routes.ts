import { createProjectSchema, updateProjectSchema } from "@devpulse/shared";
import { Router } from "express";
import { rateLimit } from "../../middleware/rate-limit.js";
import { currentUserId } from "../../middleware/session.js";
import {
  createProject,
  deleteProject,
  getOwnedProject,
  listProjects,
  replaceApiKey,
  updateProject,
} from "./projects.service.js";

export const projectRoutes = Router();

projectRoutes.get("/", async (req, res) => {
  res.json(await listProjects(currentUserId(req)));
});

projectRoutes.post("/", async (req, res) => {
  const { name } = createProjectSchema.parse(req.body);
  res.status(201).json(await createProject(currentUserId(req), name));
});

projectRoutes.get("/:projectId", async (req, res) => {
  res.json(await getOwnedProject(currentUserId(req), req.params.projectId));
});

projectRoutes.patch("/:projectId", async (req, res) => {
  const changes = updateProjectSchema.parse(req.body);
  res.json(await updateProject(currentUserId(req), req.params.projectId, changes));
});

// Both briefly pause saving in all projects, so one user must not be able to repeat them endlessly.
const replaceOrDeleteLimit = rateLimit({ name: "replace-delete", limit: 20, windowSeconds: 60, key: currentUserId });

projectRoutes.post("/:projectId/rotate-key", replaceOrDeleteLimit, async (req, res) => {
  res.json(await replaceApiKey(currentUserId(req), req.params.projectId));
});

projectRoutes.delete("/:projectId", replaceOrDeleteLimit, async (req, res) => {
  await deleteProject(currentUserId(req), req.params.projectId);
  res.status(204).end();
});
