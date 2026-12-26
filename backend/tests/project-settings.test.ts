import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Request, RequestHandler } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { getEventQueue } from "../src/queue/event-queue.js";
import { closeLiveStreams } from "../src/realtime/live-streams.js";
import { saveEvent } from "../src/workers/save-event.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

// Limits are counted per address, which this file shares with the test files that run at the same time.
const counted = vi.hoisted(() => vi.fn<(key: string) => void>());
vi.mock("../src/middleware/rate-limit.js", () => ({
  rateLimit: ({ key }: { key: (req: Request) => string }): RequestHandler => (req, _res, next) => {
    counted(key(req));
    next();
  },
  useUp: async () => {},
  getUsed: async () => ({ count: 0, endsAt: new Date() }),
}));

afterAll(async () => {
  await closeLiveStreams();
  await closeConnections();
});

let owner: Awaited<ReturnType<typeof loggedInAgent>>;
let project: { id: string; name: string; apiKey: string };
let url: string;
beforeEach(async () => {
  // Another test file runs a worker on the same queue.
  vi.spyOn(getEventQueue(), "add").mockResolvedValue({} as never);
  owner = await loggedInAgent();
  project = (await owner.post("/api/projects").send({ name: "Shop" })).body;
  url = `/api/projects/${project.id}`;
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function report(apiKey = project.apiKey, origin?: string) {
  const req = request(app).post("/api/ingest/events").set("x-api-key", apiKey);
  if (origin) req.set("Origin", origin);
  return req.send({ message: "boom" });
}

const save = (projectId = project.id, message = "boom") =>
  saveEvent({ id: randomUUID(), projectId, event: { type: "Error", message, timestamp: new Date().toISOString() } });

/** Holds one request between its reading of the project and its use of the result. */
function pauseNextLookup() {
  const original = prisma.project.findUnique.bind(prisma.project);
  let reached!: () => void;
  let resume!: () => void;
  const hasRead = new Promise<void>((resolve) => (reached = resolve));
  const resumed = new Promise<void>((resolve) => (resume = resolve));
  vi.spyOn(prisma.project, "findUnique").mockImplementationOnce((async (args: never) => {
    const row = await original(args);
    reached();
    await resumed;
    return row;
  }) as never);
  return { hasRead, resume };
}

describe("ownership", () => {
  it("answers 404 to other users and 401 to visitors, and changes nothing", async () => {
    const stranger = await loggedInAgent();
    for (const [client, status] of [[stranger, 404], [request(app), 401]] as const) {
      expect((await client.patch(url).send({ name: "Mine" })).status).toBe(status);
      expect((await client.post(`${url}/rotate-key`)).status).toBe(status);
      expect((await client.delete(url)).status).toBe(status);
    }
    expect((await owner.get(url)).body).toEqual(project);
    expect((await owner.delete("/api/projects/not-an-id")).status).toBe(404);
  });
});

describe("PATCH /api/projects/:id", () => {
  it("changes only what was sent", async () => {
    expect((await owner.patch(url).send({ name: " Store " })).body).toEqual({ ...project, name: "Store" });
    const allowedOrigins = ["https://shop.example.com"];
    const res = await owner.patch(url).send({ allowedOrigins });
    expect(res.body).toEqual({ ...project, name: "Store", allowedOrigins });
    expect((await owner.get(url)).body).toEqual(res.body);
  });

  it("rejects an empty name and an address with a path", async () => {
    expect((await owner.patch(url).send({ name: " " })).status).toBe(400);
    expect((await owner.patch(url).send({ allowedOrigins: ["https://shop.example.com/a"] })).status).toBe(400);
  });
});

describe("allowed websites", () => {
  it("applies to the next request, also when the key is cached", async () => {
    expect((await report(undefined, "https://evil.example.com")).status).toBe(202);
    await owner.patch(url).send({ allowedOrigins: ["https://shop.example.com"] });
    const refused = await report(undefined, "https://evil.example.com");
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("origin_not_allowed");
    expect(refused.headers["access-control-allow-origin"]).toBe("*");
    expect((await report(undefined, "null")).status).toBe(403);
    expect((await report(undefined, "https://shop.example.com")).status).toBe(202);
    expect((await report()).status).toBe(202);
    await owner.patch(url).send({ allowedOrigins: [] });
    expect((await report(undefined, "https://evil.example.com")).status).toBe(202);
  });

  it.each([
    ["HTTPS://Shop.Example.com:443/", "https://shop.example.com"],
    ["http://localhost:80", "http://localhost"],
    ["http://localhost:5173", "http://localhost:5173"],
    ["https://shop.example.com:0443", "https://shop.example.com"],
    ["http://[0:0::1]:8080", "http://[::1]:8080"],
  ])("compares %s as browsers send it", async (written, sent) => {
    expect((await owner.patch(url).send({ allowedOrigins: [written] })).body.allowedOrigins).toEqual([sent]);
    expect((await report(undefined, sent)).status).toBe(202);
  });

  it("does not let other websites use up the project's limit", async () => {
    await owner.patch(url).send({ allowedOrigins: ["https://shop.example.com"] });
    await report(undefined, "https://evil.example.com");
    expect(counted).not.toHaveBeenCalledWith(project.id);
    await report(undefined, "https://shop.example.com");
    expect(counted).toHaveBeenCalledWith(project.id);
  });
});

describe("POST /api/projects/:id/rotate-key", () => {
  it("replaces the key at once, also when it is cached", async () => {
    expect((await report()).status).toBe(202);
    const query = vi.spyOn(prisma.project, "findUnique");
    expect((await report()).status).toBe(202);
    expect(query).not.toHaveBeenCalled();

    const res = await owner.post(`${url}/rotate-key`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...project, apiKey: expect.stringMatching(/^dp_.{32}$/) });
    expect(res.body.apiKey).not.toBe(project.apiKey);
    expect((await report()).status).toBe(401);
    expect((await report(res.body.apiKey)).status).toBe(202);
  });

  it("is not undone by a request that read the old key before", async () => {
    const { hasRead, resume } = pauseNextLookup();
    const early = report();
    await hasRead;
    await owner.post(`${url}/rotate-key`);
    resume();
    await early;
    expect((await report()).status).toBe(401);
  });

  it("is not undone by a request that reads the old key just before the commit", async () => {
    const original = redis.set.bind(redis);
    vi.spyOn(redis, "set").mockImplementation((async (...args: Parameters<typeof original>) => {
      const result = await original(...args);
      // The cache was just cleared, and the new key is not committed yet.
      if (args[1] === "changed") expect((await report()).status).toBe(202);
      return result;
    }) as never);
    await owner.post(`${url}/rotate-key`);
    expect((await report()).status).toBe(401);
  });

  it("changes nothing when Redis fails", async () => {
    await report();
    vi.spyOn(redis, "set").mockRejectedValueOnce(new Error("Redis is down"));
    const res = await owner.post(`${url}/rotate-key`);
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain("could not be made");
    expect((await owner.get(url)).body).toEqual(project);
    expect((await report()).status).toBe(202);
  });

  it("leaves one working key after simultaneous replacements", async () => {
    const replies = await Promise.all([1, 2, 3].map(() => owner.post(`${url}/rotate-key`)));
    const current = (await owner.get(url)).body.apiKey;
    expect((await report(current)).status).toBe(202);
    expect((await report()).status).toBe(401);
    for (const { status, body } of replies) {
      expect([200, 409]).toContain(status);
      if (status === 200 && body.apiKey !== current) expect((await report(body.apiKey)).status).toBe(401);
    }
  });
});

describe("DELETE /api/projects/:id", () => {
  it("removes the project with its issues and events, and nothing else", async () => {
    const other = (await owner.post("/api/projects").send({ name: "Other" })).body;
    await save();
    await save();
    await save(project.id, "another");
    await save(other.id);
    await report();

    const res = await owner.delete(url);
    expect(res.status).toBe(204);
    expect((await owner.get(url)).status).toBe(404);
    expect((await owner.delete(url)).status).toBe(404);
    expect((await owner.get("/api/projects")).body).toEqual([other]);
    expect((await report()).status).toBe(401);
    expect(await prisma.issue.count({ where: { projectId: project.id } })).toBe(0);
    expect(await prisma.event.count({ where: { issue: { projectId: other.id } } })).toBe(1);
    expect(await save()).toEqual({ status: "project-deleted" });
  });

  it("is not undone by a request that read the key before", async () => {
    const { hasRead, resume } = pauseNextLookup();
    const early = report();
    await hasRead;
    await owner.delete(url);
    resume();
    await early;
    expect((await report()).status).toBe(401);
  });

  it("accepts two requests at once", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, n) => save(project.id, `error ${"x".repeat(n)}`)));
    const statuses = (await Promise.all([owner.delete(url), owner.delete(url)])).map((res) => res.status);
    expect(statuses.every((status) => [204, 404, 409].includes(status))).toBe(true);
    expect(statuses).toContain(204);
    expect((await owner.get(url)).status).toBe(404);
  });

  it("does not wait for a pause in a busy project", async () => {
    let stopped = false;
    const saving = Array.from({ length: 5 }, async (_, n) => {
      while (!stopped) await save(project.id, `error ${"x".repeat(n)}`);
    });
    try {
      expect((await owner.post(`${url}/rotate-key`)).status).toBe(200);
      expect((await owner.delete(url)).status).toBe(204);
    } finally {
      stopped = true;
      await Promise.all(saving);
    }
    expect(await prisma.issue.count({ where: { projectId: project.id } })).toBe(0);
  }, 15_000);

  it("ends the project's live streams and no others", async () => {
    const other = (await owner.post("/api/projects").send({ name: "Other" })).body;
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const login = await request(app).post("/api/auth/register").send({ email: `${randomUUID()}@example.com`, password: "correct-horse" });
    const cookie = login.headers["set-cookie"]![0]!.split(";")[0]!;
    const { id: ownerId } = login.body;
    await prisma.project.updateMany({ where: { id: { in: [project.id, other.id] } }, data: { ownerId } });
    const open = (id: string) => fetch(`${base}/api/projects/${id}/stream`, { headers: { cookie } });
    const [deleted, kept] = await Promise.all([open(project.id), open(other.id)]);

    let keptEnded = false;
    const keptText = kept.text().catch(() => "").then(() => (keptEnded = true));
    const res = await fetch(`${base}${url}`, { method: "DELETE", headers: { cookie } });
    expect(res.status).toBe(204);
    expect(await deleted.text()).toContain("connected");
    expect(keptEnded).toBe(false);
    expect((await open(project.id)).status).toBe(404);

    await closeLiveStreams();
    await keptText;
    server.close();
  });
});
