import type { EventStats, StatsPeriod } from "@devpulse/shared";
import { env } from "../../config/env.js";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { getOwnedIssue } from "../issues/issues.service.js";
import { getOwnedProject } from "../projects/projects.service.js";

const PERIODS = {
  "24h": { unit: "hour", count: 24 },
  "7d": { unit: "day", count: 7 },
  "30d": { unit: "day", count: 30 },
} as const;

interface StatsOptions {
  period: StatsPeriod;
  timeZone: string;
  now?: Date;
}

export async function getIssueStats(ownerId: string, issueId: unknown, options: StatsOptions): Promise<EventStats> {
  const issue = await getOwnedIssue(ownerId, issueId);
  return countEvents(Prisma.sql`"issueId" = ${issue.id}::uuid`, options);
}

export async function getProjectStats(ownerId: string, projectId: unknown, options: StatsOptions): Promise<EventStats> {
  const project = await getOwnedProject(ownerId, projectId);
  return countEvents(
    Prisma.sql`"issueId" IN (SELECT id FROM "Issue" WHERE "projectId" = ${project.id}::uuid)`,
    options,
  );
}

/** Counts per hour or per day, with zero for the empty ones. The last one is the current, unfinished hour or day. */
async function countEvents(filter: Prisma.Sql, { period, timeZone, now = new Date() }: StatsOptions): Promise<EventStats> {
  const { unit, count } = PERIODS[period];
  // Days start at the reader's midnight. Hours are cut in UTC, where no hour repeats when clocks change.
  const zone = unit === "day" ? timeZone : "UTC";
  const step = Prisma.sql`${`1 ${unit}`}::interval`;
  const buckets = await prisma.$queryRaw<{ start: Date; count: number }[]>`
    WITH bounds AS (
      SELECT date_trunc(${unit}, ${now}::timestamptz, ${zone}) AS latest
    ), buckets AS (
      SELECT generate_series(date_subtract(latest, ${count - 1} * ${step}, ${zone}), latest, ${step}, ${zone}) AS start
      FROM bounds
    ), counts AS (
      SELECT date_trunc(${unit}, "timestamp", ${zone}) AS start, count(*)::int AS count
      FROM "Event"
      WHERE ${filter} AND "timestamp" >= (SELECT min(start) FROM buckets)
      GROUP BY 1
    )
    SELECT buckets.start, coalesce(counts.count, 0) AS count
    FROM buckets LEFT JOIN counts USING (start)
    ORDER BY buckets.start`;
  return {
    buckets: buckets.map((bucket) => ({ start: bucket.start.toISOString(), count: bucket.count })),
    retentionDays: env.EVENT_RETENTION_DAYS,
  };
}
