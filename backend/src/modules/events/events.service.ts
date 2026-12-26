import type { Event, EventPage, pageQuerySchema } from "@devpulse/shared";
import type { z } from "zod";
import { Prisma, type Event as EventRow } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { getOwnedIssue } from "../issues/issues.service.js";
import { decodeCursor, toPage } from "../issues/paging.js";

const toEvent = (row: EventRow): Event => ({
  id: row.id,
  issueId: row.issueId,
  message: row.message,
  stackTrace: row.stackTrace,
  browser: row.browser,
  url: row.url,
  payload: row.payload as Event["payload"],
  environment: row.environment,
  release: row.release,
  timestamp: row.timestamp.toISOString(),
});

export async function listEvents(
  ownerId: string,
  issueId: unknown,
  { cursor, limit }: z.output<typeof pageQuerySchema>,
): Promise<EventPage> {
  const after = cursor === undefined ? null : decodeCursor(cursor);
  const issue = await getOwnedIssue(ownerId, issueId);
  // Raw SQL for the same reasons as in listIssues.
  const rows = await prisma.$queryRaw<EventRow[]>`
    SELECT "id", "issueId", "message", "stackTrace", "browser", "url", "payload", "environment", "release", "timestamp"
    FROM "Event"
    WHERE "issueId" = ${issue.id}::uuid
      ${after ? Prisma.sql`AND ("timestamp", "id") < (${after.time}::timestamptz, ${after.id}::uuid)` : Prisma.empty}
    ORDER BY "timestamp" DESC, "id" DESC
    LIMIT ${limit + 1}`;
  const page = toPage(rows, limit, (row) => ({ time: row.timestamp, id: row.id }));
  return { ...page, items: page.items.map(toEvent) };
}
