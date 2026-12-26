import { randomUUIDv7 } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import type { EventJob } from "../queue/event-queue.js";
import { fingerprint } from "./fingerprint.js";

export type SaveResult = { status: "saved"; issueId: string } | { status: "duplicate" } | { status: "project-deleted" };

const MAX_TITLE_LENGTH = 200;
/** Keeps the issue row small when an app sends a different name every time. */
const MAX_ENVIRONMENTS = 20;

/** Thrown inside the transaction to undo the issue update. */
class DuplicateEvent extends Error {}

/** Saves the event under its issue. Safe to call again, also at the same time, with the same job. */
export async function saveEvent({ id, projectId, event }: EventJob): Promise<SaveResult> {
  const { type, message, stackTrace, browser, url, payload, timestamp, environment, release } = event;
  const issueFingerprint = fingerprint(event);
  const title = issueTitle(type, message);

  try {
    return await prisma.$transaction(async (tx): Promise<SaveResult> => {
      // The lock keeps the project from being deleted until this transaction ends.
      const projects = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid FOR KEY SHARE`;
      if (projects.length === 0) return { status: "project-deleted" };

      // This locks the issue row, so other events of the same issue wait here for their turn.
      const [issue] = await tx.$queryRaw<[{ id: string }]>`
        INSERT INTO "Issue" AS issue (id, "projectId", fingerprint, title, count, environments, "firstSeen", "lastSeen")
        VALUES (${randomUUIDv7()}::uuid, ${projectId}::uuid, ${issueFingerprint}, ${title}, 1,
                ${environment ? [environment] : []}::text[],
                ${timestamp}::timestamptz, ${timestamp}::timestamptz)
        ON CONFLICT ("projectId", fingerprint) DO UPDATE SET
          count = issue.count + 1,
          environments = CASE
            WHEN EXCLUDED.environments <@ issue.environments OR cardinality(issue.environments) >= ${MAX_ENVIRONMENTS}
            THEN issue.environments ELSE issue.environments || EXCLUDED.environments END,
          "firstSeen" = LEAST(issue."firstSeen", EXCLUDED."firstSeen"),
          "lastSeen" = GREATEST(issue."lastSeen", EXCLUDED."lastSeen"),
          status = CASE WHEN issue.status = 'RESOLVED' THEN 'UNRESOLVED' ELSE issue.status END
        RETURNING id`;

      const { count: inserted } = await tx.event.createMany({
        data: [{ id, issueId: issue.id, message, stackTrace, browser, url, payload, timestamp, environment, release }],
        skipDuplicates: true,
      });
      if (inserted === 0) throw new DuplicateEvent();
      return { status: "saved", issueId: issue.id };
    });
  } catch (err) {
    if (err instanceof DuplicateEvent) return { status: "duplicate" };
    throw err;
  }
}

export function issueTitle(type: string, message: string): string {
  const text = message.replace(/\s+/g, " ").trim();
  const startsWithType = text === type || text.startsWith(`${type}:`);
  const title = startsWithType ? text : [type, text].filter(Boolean).join(": ");
  // The cut may split an emoji in two, so drop a leftover first half.
  return title.slice(0, MAX_TITLE_LENGTH).replace(/[\uD800-\uDBFF]$/, "") || "Unknown error";
}
