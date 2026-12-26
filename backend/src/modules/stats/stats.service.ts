import type { EventStats, StatsPeriod } from "@devpulse/shared";
import { env } from "../../config/env.js";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { createSharedWork } from "../../lib/shared-work.js";
import { getOwnedIssue } from "../issues/issues.service.js";
import { getOwnedProject } from "../projects/projects.service.js";

const PERIODS = {
  "24h": { unit: "hour", count: 24 },
  "7d": { unit: "day", count: 7 },
  "30d": { unit: "day", count: 30 },
} as const;

/** In a very large project a chart takes seconds. Without a limit, charts would use all database connections. */
const MAX_CHARTS_AT_ONCE = 3;
const shareChart = createSharedWork(MAX_CHARTS_AT_ONCE);

interface StatsOptions {
  period: StatsPeriod;
  timeZone: string;
  now?: Date;
}

export async function getIssueStats(ownerId: string, issueId: unknown, options: StatsOptions): Promise<EventStats> {
  const issue = await getOwnedIssue(ownerId, issueId);
  return countEvents(issue.id, Prisma.sql`"issueId" = ${issue.id}::uuid`, options);
}

export async function getProjectStats(ownerId: string, projectId: unknown, options: StatsOptions): Promise<EventStats> {
  const project = await getOwnedProject(ownerId, projectId);
  return countEvents(
    project.id,
    Prisma.sql`"issueId" IN (SELECT id FROM "Issue" WHERE "projectId" = ${project.id}::uuid)`,
    options,
  );
}

function countEvents(id: string, filter: Prisma.Sql, options: StatsOptions): Promise<EventStats> {
  const key = JSON.stringify([id, options.period, options.timeZone, options.now]);
  return shareChart(key, () => queryCounts(filter, options));
}

/** Counts per hour or per day, with zero for the empty ones. The last one is the current, unfinished hour or day. */
async function queryCounts(filter: Prisma.Sql, { period, timeZone, now = new Date() }: StatsOptions): Promise<EventStats> {
  const { unit, count } = PERIODS[period];
  // Days start at the reader's midnight. Hours are cut in UTC, where no hour repeats when clocks change.
  const zone = unit === "day" ? timeZone : "UTC";
  // Steps and matches use the local date and time without a zone. Where clocks change at midnight, a day
  // starts at 01:00, and stepping from there would miss the start of every later day.
  const buckets = await prisma.$queryRaw<{ start: Date; count: number }[]>`
    WITH latest AS (
      SELECT date_trunc(${unit}, ${now}::timestamptz AT TIME ZONE ${zone}) AS local
    ), buckets AS (
      SELECT series.local, series.local AT TIME ZONE ${zone} AS start
      FROM latest, generate_series(latest.local - ${`${count - 1} ${unit}`}::interval, latest.local, ${`1 ${unit}`}::interval) AS series(local)
    ), counts AS (
      SELECT date_trunc(${unit}, "timestamp" AT TIME ZONE ${zone}) AS local, count(*)::int AS count
      FROM "Event"
      -- The extra hour covers a midnight that happens twice. The join drops what is too old.
      WHERE ${filter} AND "timestamp" >= (SELECT min(start) - interval '1 hour' FROM buckets)
      GROUP BY 1
    )
    SELECT buckets.start, coalesce(counts.count, 0) AS count
    FROM buckets LEFT JOIN counts USING (local)
    ORDER BY buckets.local`;
  return {
    buckets: buckets.map((bucket) => ({ start: bucket.start.toISOString(), count: bucket.count })),
    retentionDays: env.EVENT_RETENTION_DAYS,
  };
}
