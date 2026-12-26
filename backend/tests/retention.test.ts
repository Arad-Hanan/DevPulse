import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { getEventQueue, type EventJob } from "../src/queue/event-queue.js";
import { deleteOldEvents, RETENTION_LOCK, startRetention } from "../src/workers/retention.js";
import { saveEvent } from "../src/workers/save-event.js";
import { closeConnections, uniqueEmail } from "./helpers.js";

// Other test files share this database and use events from 2026. Everything here happens around 1980 instead,
// so that no run in this file can delete their events.
const CUTOFF = new Date("1980-01-01T00:00:00.000Z");
const before = (ms: number) => new Date(CUTOFF.getTime() - ms).toISOString();
const OLD = before(1);

const DAY_MS = 24 * 60 * 60 * 1_000;
/** Makes startRetention arrive at CUTOFF. */
const now = () => CUTOFF.getTime() + env.EVENT_RETENTION_DAYS * DAY_MS;

afterAll(closeConnections);

let projectId: string;
beforeEach(async () => {
  const project = await prisma.project.create({
    data: { name: "Shop", apiKey: randomUUID(), owner: { create: { email: uniqueEmail(), passwordHash: "x" } } },
  });
  projectId = project.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await redis.del(RETENTION_LOCK);
  await prisma.project.delete({ where: { id: projectId } });
});

const job = (timestamp: string): EventJob => ({
  id: randomUUID(),
  projectId,
  event: { type: "TypeError", message: "boom", timestamp },
});

async function save(...timestamps: string[]): Promise<string[]> {
  const jobs = timestamps.map(job);
  for (const each of jobs) await saveEvent(each);
  return jobs.map(({ id }) => id);
}

const repeat = (count: number, timestamp: string) => Array.from({ length: count }, () => timestamp);
const remaining = async () => (await prisma.event.findMany({ where: { issue: { projectId } } })).map(({ id }) => id);
const onlyIssue = () => prisma.issue.findFirstOrThrow({ where: { projectId } });

const clean = (options = {}, signal = new AbortController().signal) =>
  deleteOldEvents(CUTOFF, signal, { pauseMs: 0, ...options });

describe("deleting old events", () => {
  it("deletes only events from before the cut-off", async () => {
    const [, , atCutoff, after] = await save(before(DAY_MS), before(1), before(0), before(-1));
    expect(await clean()).toBe(2);
    expect((await remaining()).sort()).toEqual([atCutoff, after].sort());
  });

  it("does not change the issue, even when no event is left", async () => {
    await save(before(DAY_MS), before(1));
    const issue = await onlyIssue();
    expect(await clean()).toBe(2);
    expect(await remaining()).toEqual([]);
    expect(await onlyIssue()).toEqual(issue);
    expect(issue).toMatchObject({ count: 2, firstSeen: new Date(before(DAY_MS)), lastSeen: new Date(before(1)) });
  });

  it("works through several batches and logs one line", async () => {
    const info = vi.spyOn(logger, "info");
    await save(...repeat(7, OLD));
    expect(await clean({ batchSize: 3 })).toBe(7);
    expect(await remaining()).toEqual([]);
    expect(info).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deleted: 7 }), "Deleted old events");
  });

  it("logs nothing when there is nothing to delete", async () => {
    const info = vi.spyOn(logger, "info");
    expect(await clean()).toBe(0);
    expect(info).not.toHaveBeenCalled();
  });

  it("stops between batches", async () => {
    await save(...repeat(6, OLD));
    const stop = new AbortController();
    const running = clean({ batchSize: 2, pauseMs: 60_000 }, stop.signal);
    await vi.waitFor(async () => expect(await remaining()).toHaveLength(4));
    stop.abort();
    expect(await running).toBe(2);
    expect(await remaining()).toHaveLength(4);
    expect(await redis.exists(RETENTION_LOCK)).toBe(0);
  });

  it("does not wait for locked events", async () => {
    const [locked] = await save(OLD, OLD);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Event" WHERE id = ${locked}::uuid FOR UPDATE`;
      expect(await clean()).toBe(1);
    });
    expect(await remaining()).toEqual([locked]);
  });
});

describe("runs at the same time", () => {
  it("lets only one of them clean", async () => {
    await save(...repeat(6, OLD));
    const results = await Promise.all([clean({ batchSize: 2 }), clean({ batchSize: 2 })]);
    expect(results.sort()).toEqual([0, 6]);
  });

  it("takes over when the lock of a dead process has ended", async () => {
    await save(OLD);
    await redis.set(RETENTION_LOCK, "dead process");
    expect(await clean()).toBe(0);
    await redis.pexpire(RETENTION_LOCK, 1);
    await vi.waitFor(async () => expect(await clean()).toBe(1));
  });

  it("deletes everything once when a second run starts because the first lost its lock", async () => {
    await save(...repeat(6, OLD));
    const first = clean({ batchSize: 2, pauseMs: 100 });
    await vi.waitFor(async () => expect(await remaining()).toHaveLength(4));
    await redis.del(RETENTION_LOCK);
    const results = await Promise.all([first, clean({ batchSize: 2 })]);
    expect(results[0]! + results[1]!).toBe(6);
    expect(await onlyIssue()).toMatchObject({ count: 6 });
  });
});

describe("events whose job may run again", () => {
  it("are kept until the job is gone, so that the issue is not counted twice", async () => {
    const saved = job(OLD);
    await saveEvent(saved);
    // Delayed, like a job that waits for its next attempt. It also keeps the workers of other test files away.
    const waiting = await getEventQueue().add("event", saved, { jobId: saved.id, delay: DAY_MS });
    await save(...repeat(3, OLD));

    expect(await clean({ batchSize: 1 })).toBe(3);
    expect(await remaining()).toEqual([saved.id]);
    expect(await saveEvent(saved)).toEqual({ status: "duplicate" });
    expect(await onlyIssue()).toMatchObject({ count: 4 });

    await waiting.remove();
    expect(await clean()).toBe(1);
  });

  it("are deleted when Redis still remembers the job but it is finished", async () => {
    const [id] = await save(OLD);
    const finished = await getEventQueue().add("event", job(OLD), { jobId: id!, delay: DAY_MS });
    finished.finishedOn = 1;
    vi.spyOn(getEventQueue(), "getJob").mockResolvedValue(finished);
    expect(await clean()).toBe(1);
    await finished.remove();
  });
});

describe("the schedule", () => {
  it("also deletes source maps that were not uploaded again for 90 days", async () => {
    const addMap = (file: string, days: number) =>
      prisma.sourceMap.create({
        data: { projectId, release: "1", file, content: new Uint8Array(1), size: 1, uploadedAt: new Date(now() - days * DAY_MS) },
      });
    for (let n = 0; n < 60; n++) await addMap(`${n}.js`, 91);
    await addMap("recent.js", 89);
    const retention = startRetention({ startDelayMs: 0, now });
    await vi.waitFor(async () => {
      const maps = await prisma.sourceMap.findMany({ where: { projectId }, select: { file: true } });
      expect(maps).toEqual([{ file: "recent.js" }]);
    });
    await retention.close();
  });

  it.each([
    ["Redis", () => vi.spyOn(redis, "set").mockRejectedValueOnce(new Error("Redis is down"))],
    ["the database", () => vi.spyOn(prisma, "$executeRaw").mockRejectedValueOnce(new Error("No database"))],
  ])("tries again at the next run after a failure of %s", async (_, breakOnce) => {
    const error = vi.spyOn(logger, "error");
    const [, recent] = await save(OLD, before(0));
    breakOnce();
    const retention = startRetention({ startDelayMs: 0, intervalMs: 10, now });
    await vi.waitFor(async () => expect(await remaining()).toEqual([recent]));
    await retention.close();
    expect(error).toHaveBeenCalledOnce();
  });

  it("closes at once while waiting for the first or the next run", async () => {
    await startRetention({ now }).close();

    await save(OLD);
    const retention = startRetention({ startDelayMs: 0, now });
    await vi.waitFor(async () => expect(await remaining()).toEqual([]));
    await retention.close();
  });
});
