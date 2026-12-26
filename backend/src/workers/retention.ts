import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { deleteSourceMaps, SOURCE_MAP_DAYS } from "../modules/source-maps/source-maps.service.js";
import { getEventQueue } from "../queue/event-queue.js";
import type { RunningWorkers } from "./index.js";

const DAY_MS = 24 * 60 * 60 * 1_000;

export const RETENTION_LOCK = "retention:lock";
/** Much longer than one batch. After a crash, another process can clean once this has passed. */
const LOCK_MS = 60_000;

const RENEW_LOCK = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("PEXPIRE", KEYS[1], ARGV[2]) end
  return 0`;
const RELEASE_LOCK = `
  if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end
  return 0`;

const defaults = {
  batchSize: 1_000,
  pauseMs: 100,
  // Leaves a restarted worker time for the waiting events, and the lock of a crashed one time to end.
  startDelayMs: LOCK_MS,
  intervalMs: 60 * 60 * 1_000,
  now: Date.now,
};
export type RetentionOptions = Partial<typeof defaults>;

/**
 * Deletes events older than EVENT_RETENTION_DAYS and old source maps, a minute after the start and then every hour.
 * Issues and their counts stay.
 */
export function startRetention(options: RetentionOptions = {}): RunningWorkers {
  const { startDelayMs, intervalMs, now } = { ...defaults, ...options };
  const stop = new AbortController();

  async function runUntilStopped() {
    await pause(startDelayMs, stop.signal);
    while (!stop.signal.aborted) {
      try {
        const cutoff = new Date(now() - env.EVENT_RETENTION_DAYS * DAY_MS);
        await deleteOldEvents(cutoff, stop.signal, options);
        await deleteSourceMaps({ uploadedAt: { lt: new Date(now() - SOURCE_MAP_DAYS * DAY_MS) } });
      } catch (err) {
        logger.error({ err }, "Could not delete old data, trying again at the next run");
      }
      await pause(intervalMs, stop.signal);
    }
  }
  const stopped = runUntilStopped();

  return {
    close: async () => {
      stop.abort();
      await stopped;
    },
  };
}

/** Deletes events from before the cut-off. Does nothing while another process is doing so. */
export async function deleteOldEvents(
  cutoff: Date,
  signal: AbortSignal,
  options: RetentionOptions = {},
): Promise<number> {
  const { batchSize, pauseMs } = { ...defaults, ...options };
  const token = randomUUID();
  if (!(await redis.set(RETENTION_LOCK, token, "PX", LOCK_MS, "NX"))) return 0;

  const startedAt = performance.now();
  const unfinished: string[] = [];
  let deleted = 0;
  try {
    while (!signal.aborted && (await redis.eval(RENEW_LOCK, 1, RETENTION_LOCK, token, LOCK_MS))) {
      const events = await prisma.event.findMany({
        where: { timestamp: { lt: cutoff }, id: { notIn: unfinished } },
        orderBy: { timestamp: "asc" },
        take: batchSize,
        select: { id: true },
      });
      const ids = events.map(({ id }) => id);
      const kept = await withUnfinishedJob(ids);
      unfinished.push(...kept);
      deleted += await deleteEvents(ids.filter((id) => !kept.includes(id)));
      if (events.length < batchSize) break;
      await pause(pauseMs, signal);
    }
  } finally {
    if (deleted > 0) {
      logger.info({ deleted, cutoff, durationMs: Math.round(performance.now() - startedAt) }, "Deleted old events");
    }
    await redis.eval(RELEASE_LOCK, 1, RETENTION_LOCK, token);
  }
  return deleted;
}

/**
 * A job can run again after its event was saved, for example when the worker died before finishing it.
 * Only the saved event then keeps the issue from being counted twice, so it must stay until the job is finished.
 */
async function withUnfinishedJob(ids: string[]): Promise<string[]> {
  const queue = getEventQueue();
  const jobs = await Promise.all(ids.map((id) => queue.getJob(id)));
  return ids.filter((_, index) => jobs[index] && !jobs[index].finishedOn);
}

/** Skips rows that are locked, such as those of a project being deleted, so it never waits or deadlocks. */
function deleteEvents(ids: string[]): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "Event" WHERE id IN (
      SELECT id FROM "Event" WHERE id = ANY(${ids}::uuid[]) FOR UPDATE SKIP LOCKED
    )`;
}

/** Ends early when stopped. */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch(() => {});
}
