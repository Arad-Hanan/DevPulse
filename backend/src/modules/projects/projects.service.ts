import { randomBytes } from "node:crypto";
import type { Project, UpdateProjectInput } from "@devpulse/shared";
import { z } from "zod";
import type { Prisma, Project as ProjectRow } from "../../generated/prisma/client.js";
import { HttpError, notFound } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { invalidateApiKey } from "../../middleware/api-key.js";
import { endProjectStreams } from "../../realtime/live-streams.js";
import { deleteSourceMaps } from "../source-maps/source-maps.service.js";

/** Limits the space that one account can take up, because source maps are limited for each project. */
export const MAX_PROJECTS = 20;
const ISSUES_PER_BATCH = 500;
const EVENTS_PER_BATCH = 5_000;

const newApiKey = () => `dp_${randomBytes(24).toString("base64url")}`;

const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  apiKey: row.apiKey,
  allowedOrigins: row.allowedOrigins,
  createdAt: row.createdAt.toISOString(),
});

export async function createProject(ownerId: string, name: string): Promise<Project> {
  return prisma.$transaction(async (tx) => {
    // The lock makes requests of the same user take turns, so that the count is right.
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE id = ${ownerId}::uuid FOR NO KEY UPDATE`;
    if ((await tx.project.count({ where: { ownerId } })) >= MAX_PROJECTS) {
      throw new HttpError(403, "too_many_projects", `You can have up to ${MAX_PROJECTS} projects. Delete one first.`);
    }
    return toProject(await tx.project.create({ data: { name, ownerId, apiKey: newApiKey() } }));
  });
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

async function changeProject(
  ownerId: string,
  projectId: unknown,
  data: UpdateProjectInput & { apiKey?: string },
): Promise<Project> {
  const { id, apiKey } = await getOwnedProject(ownerId, projectId);
  if (data.apiKey || data.allowedOrigins) await invalidateApiKey(apiKey);
  // Prisma refuses to commit after 5 seconds, which is long before the cache may be used again.
  return prisma.$transaction(async (tx) => {
    if (data.apiKey) await waitForEventsBeingSaved(tx);
    // The key is part of the condition, because the cache was cleared only for this one.
    const [row] = await tx.project.updateManyAndReturn({ where: { id, apiKey }, data });
    if (!row) throw new HttpError(409, "conflict", "The project was just changed somewhere else. Reload it and try again.");
    return toProject(row);
  });
}

/**
 * Each event being saved holds a shared lock on its project. In a busy project these overlap without a gap, and a
 * change of the key or a deletion would wait for its turn forever. New lock requests do queue behind a lock on the
 * table. This pauses saving in all projects, so the transaction has to end right after its change.
 */
async function waitForEventsBeingSaved(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`LOCK TABLE "Project" IN EXCLUSIVE MODE`;
}

export function updateProject(ownerId: string, projectId: unknown, changes: UpdateProjectInput): Promise<Project> {
  return changeProject(ownerId, projectId, changes);
}

export function replaceApiKey(ownerId: string, projectId: unknown): Promise<Project> {
  return changeProject(ownerId, projectId, { apiKey: newApiKey() });
}

/**
 * Deletes in small steps. A single DELETE would lock the project until all its events are gone, and its events in the
 * queue would wait for that lock and occupy the worker, which serves all projects. If it stops halfway, call it again.
 */
export async function deleteProject(ownerId: string, projectId: unknown): Promise<void> {
  // The key stops working first, so that no new events arrive. Those in the queue may still be saved meanwhile.
  const { id } = await replaceApiKey(ownerId, projectId);

  // Before the issues. Otherwise their waiting alerts could be locked in one order here, and in another by a user who
  // is turning off a rule.
  await prisma.alertRule.deleteMany({ where: { projectId: id } });

  // The same for source maps. The deletion waits for one that is being saved.
  await prisma.uploadToken.deleteMany({ where: { projectId: id } });
  await deleteSourceMaps({ projectId: id });

  let issueIds: string[];
  do {
    const issues = await prisma.issue.findMany({ where: { projectId: id }, select: { id: true }, take: ISSUES_PER_BATCH });
    issueIds = issues.map((issue) => issue.id);
    while ((await deleteSomeEvents(issueIds)) === EVENTS_PER_BATCH);
    await prisma.issue.deleteMany({ where: { id: { in: issueIds } } });
  } while (issueIds.length === ISSUES_PER_BATCH);

  // Only what was saved in the last moment is left for this step.
  await prisma.$transaction(async (tx) => {
    await waitForEventsBeingSaved(tx);
    // Not `delete`, which fails when another request has just finished the same work.
    await tx.project.deleteMany({ where: { id } });
  });
  await endProjectStreams(id);
}

function deleteSomeEvents(issueIds: string[]): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "Event" WHERE id IN (
      SELECT id FROM "Event" WHERE "issueId" = ANY(${issueIds}::uuid[]) LIMIT ${EVENTS_PER_BATCH}
    )`;
}
