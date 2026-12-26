import type { Issue, IssuePage, IssueStatus, issueListQuerySchema } from "@devpulse/shared";
import { z } from "zod";
import { Prisma, type Issue as IssueRow } from "../../generated/prisma/client.js";
import { notFound } from "../../lib/http-error.js";
import { publishIssueChanged } from "../../lib/live.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../lib/prisma.js";
import { getOwnedProject } from "../projects/projects.service.js";
import { decodeCursor, toPage } from "./paging.js";

const toIssue = (row: Omit<IssueRow, "fingerprint">): Issue => ({
  id: row.id,
  projectId: row.projectId,
  title: row.title,
  status: row.status,
  count: row.count,
  environments: row.environments,
  firstSeen: row.firstSeen.toISOString(),
  lastSeen: row.lastSeen.toISOString(),
});

export async function listIssues(
  ownerId: string,
  projectId: unknown,
  { status, search, environment, cursor, limit }: z.output<typeof issueListQuerySchema>,
): Promise<IssuePage> {
  const after = cursor === undefined ? null : decodeCursor(cursor);
  const project = await getOwnedProject(ownerId, projectId);
  // Raw SQL because Prisma has no row comparison, which is what lets PostgreSQL seek in the index.
  // Pass times as Date, not ISO text, so Prisma treats them exactly like the ones it stored.
  const rows = await prisma.$queryRaw<Omit<IssueRow, "fingerprint">[]>`
    SELECT "id", "projectId", "title", "status", "count", "environments", "firstSeen", "lastSeen"
    FROM "Issue"
    WHERE "projectId" = ${project.id}::uuid
      ${status ? Prisma.sql`AND "status" = ${status}::"IssueStatus"` : Prisma.empty}
      ${search ? Prisma.sql`AND "title" ILIKE ${`%${search.replace(/[\\%_]/g, "\\$&")}%`}` : Prisma.empty}
      ${environment ? Prisma.sql`AND "environments" @> ARRAY[${environment}]::text[]` : Prisma.empty}
      ${after ? Prisma.sql`AND ("lastSeen", "id") < (${after.time}::timestamptz, ${after.id}::uuid)` : Prisma.empty}
    ORDER BY "lastSeen" DESC, "id" DESC
    LIMIT ${limit + 1}`;
  const page = toPage(rows, limit, (row) => ({ time: row.lastSeen, id: row.id }));
  return { ...page, items: page.items.map(toIssue) };
}

/** Anyone with the public API key can send new names, and no one can choose from thousands. */
const MAX_ENVIRONMENTS = 100;

export async function listEnvironments(ownerId: string, projectId: unknown): Promise<string[]> {
  const project = await getOwnedProject(ownerId, projectId);
  const rows = await prisma.$queryRaw<{ name: string }[]>`
    SELECT DISTINCT name FROM "Issue", unnest("environments") AS name WHERE "projectId" = ${project.id}::uuid
    ORDER BY name LIMIT ${MAX_ENVIRONMENTS}`;
  // Sorted here because the order in PostgreSQL depends on how the database was created.
  return rows.map((row) => row.name).sort((a, b) => a.localeCompare(b, "en"));
}

function parseIssueId(issueId: unknown): string {
  const id = z.uuid().safeParse(issueId);
  if (!id.success) throw notFound("Issue");
  return id.data;
}

/** Someone else's issue looks the same as one that does not exist. */
export async function getOwnedIssue(ownerId: string, issueId: unknown): Promise<Issue> {
  const row = await prisma.issue.findFirst({ where: { id: parseIssueId(issueId), project: { ownerId } } });
  if (!row) throw notFound("Issue");
  return toIssue(row);
}

export async function updateIssueStatus(ownerId: string, issueId: unknown, status: IssueStatus): Promise<Issue> {
  // One UPDATE that also checks the owner, so nothing can change between the check and the write.
  const [row] = await prisma.issue.updateManyAndReturn({
    where: { id: parseIssueId(issueId), project: { ownerId } },
    data: { status },
  });
  if (!row) throw notFound("Issue");
  try {
    await publishIssueChanged(row.projectId, row.id);
  } catch (err) {
    logger.warn({ err, issueId: row.id }, "Could not publish an issue change");
  }
  return toIssue(row);
}
