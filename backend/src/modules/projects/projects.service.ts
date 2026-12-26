import { randomBytes } from "node:crypto";
import type { Project } from "@devpulse/shared";
import { z } from "zod";
import type { Project as ProjectRow } from "../../generated/prisma/client.js";
import { notFound } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";

const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  apiKey: row.apiKey,
  allowedOrigins: row.allowedOrigins,
  createdAt: row.createdAt.toISOString(),
});

export async function createProject(ownerId: string, name: string): Promise<Project> {
  const apiKey = `dp_${randomBytes(24).toString("base64url")}`;
  return toProject(await prisma.project.create({ data: { name, ownerId, apiKey } }));
}

export async function listProjects(ownerId: string): Promise<Project[]> {
  const rows = await prisma.project.findMany({ where: { ownerId }, orderBy: { id: "desc" } });
  return rows.map(toProject);
}

/** Someone else's project looks the same as one that does not exist. */
export async function getOwnedProject(ownerId: string, projectId: unknown): Promise<Project> {
  const id = z.uuid().safeParse(projectId);
  const row = id.success ? await prisma.project.findFirst({ where: { id: id.data, ownerId } }) : null;
  if (!row) throw notFound("Project");
  return toProject(row);
}
