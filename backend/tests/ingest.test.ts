import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { LIVE_CHANNEL } from "../src/lib/live.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { invalidateApiKey } from "../src/middleware/api-key.js";
import { INGEST_LIMIT_PER_MINUTE } from "../src/modules/ingest/ingest.routes.js";
import { enqueueEvent, getEventQueue, type EventJob } from "../src/queue/event-queue.js";
import { startWorkers, type RunningWorkers } from "../src/workers/index.js";
import { app, closeConnections, loggedInAgent, uniqueEmail } from "./helpers.js";

// The only file that touches the queue, so that no other file's worker takes these jobs.
afterAll(closeConnections);

let project: { id: string; apiKey: string; ownerId: string };
beforeEach(async () => {
  project = await prisma.project.create({
    data: { name: "Shop", apiKey: `dp_${randomUUID()}`, owner: { create: { email: uniqueEmail(), passwordHash: "x" } } },
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  const keys = await redis.keys("rate:ingest-*");
  if (keys.length) await redis.del(keys);
});

const report = (body: object | string, apiKey = project.apiKey) =>
  request(app).post("/api/ingest/events").set("x-api-key", apiKey).set("Content-Type", "application/json").send(body);

const queuedJob = async (id: string) => (await getEventQueue().getJob(id))!;

describe("POST /api/ingest/events", () => {
  it("limits what all projects of one account send in a day", async () => {
    vi.spyOn(env, "INGEST_DAILY_MB", "get").mockReturnValue(0.005);
    const second = await prisma.project.create({ data: { name: "Blog", apiKey: `dp_${randomUUID()}`, ownerId: project.ownerId } });
    const stranger = await prisma.project.create({
      data: { name: "Shop", apiKey: `dp_${randomUUID()}`, owner: { create: { email: uniqueEmail(), passwordHash: "x" } } },
    });
    const message = "x".repeat(1_900);
    expect((await report({ message })).status).toBe(202);
    const refused = await report({ message }, second.apiKey);
    expect(refused.status).toBe(429);
    expect(refused.headers["retry-after"]).toBe("3600");
    expect((await report({ message }, stranger.apiKey)).status).toBe(202);
  });

  it("queues the event without saving it", async () => {
    const time = new Date(Date.now() - 60_000).toISOString();
    const inOtherZone = new Date(Date.parse(time) + 2 * 60 * 60_000).toISOString().replace("Z", "+02:00");
    const res = await report({ message: "boom", timestamp: inOtherZone });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7/) });
    expect((await queuedJob(res.body.id)).data).toEqual({
      id: res.body.id,
      projectId: project.id,
      event: { type: "Error", message: "boom", timestamp: time },
    });
    expect(await prisma.event.count({ where: { id: res.body.id } })).toBe(0);
  });

  it("tells the owner when events are refused, and until when", async () => {
    vi.spyOn(env, "INGEST_DAILY_MB", "get").mockReturnValue(0.005);
    const owner = await loggedInAgent();
    const { apiKey } = (await owner.post("/api/projects").send({ name: "Shop" })).body;
    const usage = async () => (await owner.get("/api/usage")).body;
    expect(await usage()).toEqual({ maxBytes: 5_000, refusedUntil: null });
    await report({ message: "x".repeat(1_900) }, apiKey);
    expect((await usage()).refusedUntil).toBeNull();
    await report({ message: "x".repeat(1_900) }, apiKey);
    const hours = (Date.parse((await usage()).refusedUntil) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect((await (await loggedInAgent()).get("/api/usage")).body.refusedUntil).toBeNull();
    expect((await request(app).get("/api/usage")).status).toBe(401);
  });

  it.each([undefined, "2999-01-01T00:00:00Z", "0000-01-01T00:00:00Z", "2020-01-01T00:00:00Z"])("uses the arrival time for %s", async (timestamp) => {
    const before = Date.now();
    const res = await report({ message: "boom", timestamp });
    const time = Date.parse((await queuedJob(res.body.id)).data.event.timestamp);
    expect(time).toBeGreaterThanOrEqual(before);
    expect(time).toBeLessThanOrEqual(Date.now());
  });

  it("rejects a missing or unknown key before reading the body", async () => {
    const missing = await request(app).post("/api/ingest/events").set("Content-Type", "application/json").send("{");
    expect(missing.status).toBe(401);
    const unknown = await report("{", "dp_unknown");
    expect(unknown.status).toBe(401);
    expect(unknown.headers["access-control-allow-origin"]).toBe("*");
  });

  it("rejects invalid and oversized bodies", async () => {
    expect((await report("{")).status).toBe(400);
    expect((await report({ type: "Error" })).status).toBe(400);
    expect((await report({ message: "x", timestamp: "yesterday" })).status).toBe(400);
    expect((await report({ message: "x", payload: { text: "a".repeat(256 * 1024) } })).status).toBe(413);
    const depth = 50_000;
    expect((await report(`{"message":"x","payload":{"a":${"[".repeat(depth)}${"]".repeat(depth)}}}`)).status).toBe(400);
  });

  it("limits each project separately and lets browsers read the answer", async () => {
    const id = project.id;
    await redis.set(`rate:ingest-project:${id}`, INGEST_LIMIT_PER_MINUTE, "EX", 60);
    const res = await report({ message: "boom" });
    expect(res.status).toBe(429);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.headers["access-control-expose-headers"]).toBe("Retry-After");
    expect(res.headers["retry-after"]).toMatch(/^\d+$/);
  });

  it("limits each address before looking up the key", async () => {
    await report({ message: "boom" });
    const [key] = await redis.keys("rate:ingest-ip:*");
    await redis.set(key!, INGEST_LIMIT_PER_MINUTE, "EX", 60);
    const lookup = vi.spyOn(redis, "get");
    const res = await report({ message: "boom" }, "dp_unknown");
    expect(res.status).toBe(429);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("answers a browser preflight", async () => {
    const res = await request(app)
      .options("/api/ingest/events")
      .set("Origin", "https://shop.example.com")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "content-type,x-api-key");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.headers["access-control-allow-methods"]).toContain("POST");
    expect(res.headers["access-control-allow-headers"]).toBe("content-type, x-api-key");
    expect(res.headers).not.toHaveProperty("access-control-allow-credentials");
  });

  it("caches a key until it is invalidated", async () => {
    await report({ message: "boom" });
    await prisma.project.update({ where: { id: project.id }, data: { apiKey: randomUUID() } });
    expect((await report({ message: "boom" })).status).toBe(202);
    await invalidateApiKey(project.apiKey);
    expect((await report({ message: "boom" })).status).toBe(401);
  });

  it("answers 503 when the queue fails or does not answer", async () => {
    const add = vi.spyOn(getEventQueue(), "add");
    add.mockRejectedValueOnce(new Error("Redis is down"));
    expect((await report({ message: "boom" })).status).toBe(503);
    add.mockReturnValueOnce(new Promise(() => {}));
    expect((await report({ message: "boom" })).status).toBe(503);
  });

  it("answers 503 when Redis never answers the first check", async () => {
    vi.spyOn(redis, "eval").mockReturnValueOnce(new Promise(() => {}));
    const res = await report({ message: "boom" });
    expect(res.status).toBe(503);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });
});

describe("the whole pipeline", () => {
  let workers: RunningWorkers;
  beforeAll(() => {
    workers = startWorkers();
  });
  afterAll(() => workers.close());

  const waitFor = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });

  const newJob = (): EventJob => ({
    id: randomUUID(),
    projectId: project.id,
    event: { type: "Error", message: "boom", timestamp: new Date().toISOString() },
  });

  it("turns 100 identical reports into one issue with 100 events", async () => {
    const announced = vi.spyOn(redis, "publish");
    const responses = await Promise.all(Array.from({ length: 100 }, (_, n) => report({ message: `User ${n} not found` })));
    expect(responses.every((res) => res.status === 202)).toBe(true);
    await waitFor(async () => {
      expect(await prisma.event.count({ where: { issue: { projectId: project.id } } })).toBe(100);
    });
    const issues = await prisma.issue.findMany({ where: { projectId: project.id } });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.count).toBe(100);
    expect(announced).toHaveBeenCalledWith(
      LIVE_CHANNEL,
      JSON.stringify({ type: "issue.changed", projectId: project.id, issueId: issues[0]!.id }),
    );
  }, 30_000);

  it("counts an event once when the client sends it again, before and after it was saved", async () => {
    const clientId = randomUUID();
    const { id } = (await report({ id: clientId, message: "boom" })).body;
    const saved = async () => {
      await waitFor(async () => expect(await (await queuedJob(id))?.getState()).toBe("completed"));
      return prisma.issue.findMany({ where: { projectId: project.id }, select: { count: true } });
    };
    const responses = await Promise.all([clientId, clientId.toUpperCase(), clientId].map((id) => report({ id, message: "boom" })));
    expect(responses.map((res) => [res.status, res.body])).toEqual([1, 2, 3].map(() => [202, { id }]));
    expect(await saved()).toEqual([{ count: 1 }]);

    // Much later the queue no longer knows the job, and only the saved event shows that it is a repetition.
    await (await queuedJob(id)).remove();
    expect((await report({ id: clientId, message: "boom" })).status).toBe(202);
    expect(await saved()).toEqual([{ count: 1 }]);
  }, 30_000);

  it("does not let two projects that use the same event id affect each other", async () => {
    const other = await prisma.project.create({ data: { name: "Other", apiKey: randomUUID(), ownerId: project.ownerId } });
    const body = { id: randomUUID(), message: "boom" };
    await Promise.all([report(body), report(body, other.apiKey)]);
    await waitFor(async () => {
      expect(await prisma.issue.count({ where: { projectId: { in: [project.id, other.id] } } })).toBe(2);
    });
  }, 30_000);

  it("retries a job after a database failure", async () => {
    const job = newJob();
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("Database is down"));
    await enqueueEvent(job);
    await waitFor(async () => {
      expect(await prisma.event.count({ where: { id: job.id } })).toBe(1);
      expect(await (await queuedJob(job.id)).getState()).toBe("completed");
    });
    expect((await queuedJob(job.id)).attemptsMade).toBe(2);
  }, 30_000);

  it("does not retry when the live update fails", async () => {
    const job = newJob();
    const publish = vi.spyOn(redis, "publish").mockRejectedValue(new Error("Redis is down"));
    await enqueueEvent(job);
    await waitFor(async () => expect(await (await queuedJob(job.id)).getState()).toBe("completed"));
    expect(publish).toHaveBeenCalled();
    expect((await queuedJob(job.id)).attemptsMade).toBe(1);
  }, 30_000);

  it("drops the event of a deleted project without retrying", async () => {
    const job = newJob();
    await prisma.project.delete({ where: { id: project.id } });
    await enqueueEvent(job);
    await waitFor(async () => expect(await (await queuedJob(job.id)).getState()).toBe("completed"));
    expect((await queuedJob(job.id)).attemptsMade).toBe(1);
    expect(await prisma.event.count({ where: { id: job.id } })).toBe(0);
  }, 30_000);
});
