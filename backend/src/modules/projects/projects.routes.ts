import { createProjectSchema } from "@devpulse/shared";
import { Router } from "express";
import { currentUserId } from "../../middleware/session.js";
import { createProject, getOwnedProject, listProjects } from "./projects.service.js";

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
