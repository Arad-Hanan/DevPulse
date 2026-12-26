import { randomUUID } from "node:crypto";
import { issuePageSchema, issueSchema, type Issue } from "@devpulse/shared";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prisma } from "../src/generated/prisma/client.js";
import { LIVE_CHANNEL } from "../src/lib/live.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof loggedInAgent>>;

let owner: Agent;
let stranger: Agent;

beforeAll(async () => {
  [owner, stranger] = await Promise.all([loggedInAgent(), loggedInAgent()]);
});
afterEach(() => vi.restoreAllMocks());
afterAll(closeConnections);

const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms);

async function createProject(agent = owner): Promise<string> {
  return (await agent.post("/api/projects").send({ name: "Shop" })).body.id;
}

function createIssue(projectId: string, data: Partial<Prisma.IssueUncheckedCreateInput> = {}) {
  return prisma.issue.create({
    data: { projectId, fingerprint: randomUUID(), title: "TypeError", firstSeen: at(0), lastSeen: at(0), ...data },
  });
}

/** Follows the cursors to the end and returns the ids of each page. */
async function readPages(projectId: string, query: Record<string, string | number>): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const res = await owner.get(`/api/projects/${projectId}/issues`).query({ ...query, ...(cursor && { cursor }) });
    expect(res.status).toBe(200);
    const page = issuePageSchema.parse(res.body);
    pages.push(page.items.map((issue) => issue.id));
    cursor = page.nextCursor;
  } while (cursor && pages.length < 100);
  return pages;
}

const newestFirst = (a: { id: string; lastSeen: Date }, b: { id: string; lastSeen: Date }) =>
  Number(b.lastSeen) - Number(a.lastSeen) || (a.id < b.id ? 1 : -1);

describe("GET /api/projects/:projectId/issues", () => {
  it("lists only this project's issues, newest first", async () => {
    const [projectId, otherProjectId] = await Promise.all([createProject(), createProject()]);
    const older = await createIssue(projectId, { lastSeen: at(1), count: 3 });
    const newer = await createIssue(projectId, { lastSeen: at(2) });
    await createIssue(otherProjectId);

    const res = await owner.get(`/api/projects/${projectId}/issues`);
    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.items.map((issue: Issue) => issue.id)).toEqual([newer.id, older.id]);
    expect(res.body.items[1]).toEqual({
      id: older.id,
      projectId,
      title: "TypeError",
      status: "UNRESOLVED",
      count: 3,
      environments: [],
      firstSeen: "2026-01-01T00:00:00.000Z",
      lastSeen: "2026-01-01T00:00:00.001Z",
    });
  });

  it("returns an empty page for a project without issues", async () => {
    const res = await owner.get(`/api/projects/${await createProject()}/issues`);
    expect(res.body).toEqual({ items: [], nextCursor: null });
  });

  it("pages through equal and neighbouring timestamps without skipping or repeating", async () => {
    const projectId = await createProject();
    const issues = await Promise.all(
      Array.from({ length: 23 }, (_, i) =>
        createIssue(projectId, {
          lastSeen: i < 15 ? at(500) : at(490 + i),
          status: i % 2 ? "RESOLVED" : "UNRESOLVED",
        }),
      ),
    );
    const sorted = issues.sort(newestFirst);

    const pages = await readPages(projectId, { limit: 4 });
    expect(pages.map((page) => page.length)).toEqual([4, 4, 4, 4, 4, 3]);
    expect(pages.flat()).toEqual(sorted.map((issue) => issue.id));

    const resolved = sorted.filter((issue) => issue.status === "RESOLVED");
    expect((await readPages(projectId, { limit: 4, status: "RESOLVED" })).flat()).toEqual(resolved.map((i) => i.id));
  });

  it("has no next page when the last page is exactly full", async () => {
    const projectId = await createProject();
    await Promise.all(Array.from({ length: 4 }, () => createIssue(projectId)));
    expect((await readPages(projectId, { limit: 2 })).map((page) => page.length)).toEqual([2, 2]);
  });

  it("rejects an invalid cursor, status or limit", async () => {
    const projectId = await createProject();
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const time = at(0).toISOString();
    const cursors = [
      "",
      "garbage",
      encode(null),
      encode([time]),
      encode([time, "not-a-uuid"]),
      encode(["yesterday", randomUUID()]),
      encode(["2026-02-30T00:00:00.000Z", randomUUID()]),
      encode(["0000-01-01T00:00:00.000Z", randomUUID()]),
    ];
    for (const cursor of cursors) {
      const res = await owner.get(`/api/projects/${projectId}/issues`).query({ cursor });
      expect({ cursor, status: res.status }).toEqual({ cursor, status: 400 });
    }
    for (const query of [{ status: "OPEN" }, { limit: 0 }, { limit: 101 }, { limit: "x" }]) {
      expect((await owner.get(`/api/projects/${projectId}/issues`).query(query)).status).toBe(400);
    }
  });

  it("returns 404 for another user's, missing or malformed project", async () => {
    const projectId = await createProject();
    await createIssue(projectId);
    expect((await stranger.get(`/api/projects/${projectId}/issues`)).status).toBe(404);
    expect((await owner.get(`/api/projects/${randomUUID()}/issues`)).status).toBe(404);
    expect((await owner.get("/api/projects/not-a-uuid/issues")).status).toBe(404);
  });
});

describe("GET /api/issues/:issueId", () => {
  it("returns the issue to its owner only", async () => {
    const issue = await createIssue(await createProject());
    const res = await owner.get(`/api/issues/${issue.id}`);
    expect(res.status).toBe(200);
    expect(issueSchema.strict().parse(res.body).id).toBe(issue.id);

    expect((await stranger.get(`/api/issues/${issue.id}`)).status).toBe(404);
    expect((await owner.get(`/api/issues/${randomUUID()}`)).status).toBe(404);
    expect((await owner.get("/api/issues/not-a-uuid")).status).toBe(404);
  });
});

describe("PATCH /api/issues/:issueId", () => {
  it("changes the status and announces it", async () => {
    const projectId = await createProject();
    const [issue, untouched] = await Promise.all([createIssue(projectId), createIssue(projectId)]);
    const subscriber = redis.duplicate();
    try {
      await subscriber.subscribe(LIVE_CHANNEL);
      const message = new Promise<string>((resolve) => subscriber.once("message", (_channel, text) => resolve(text)));

      const res = await owner.patch(`/api/issues/${issue.id}`).send({ status: "RESOLVED" });
      expect(res.status).toBe(200);
      expect(issueSchema.strict().parse(res.body)).toMatchObject({ id: issue.id, status: "RESOLVED" });
      expect(JSON.parse(await message)).toEqual({ type: "issue.changed", projectId, issueId: issue.id });
    } finally {
      subscriber.disconnect();
    }
    expect((await owner.get(`/api/issues/${issue.id}`)).body.status).toBe("RESOLVED");
    expect((await owner.get(`/api/issues/${untouched.id}`)).body.status).toBe("UNRESOLVED");
  });

  it("succeeds even when the announcement fails", async () => {
    const issue = await createIssue(await createProject());
    const publish = vi.spyOn(redis, "publish").mockRejectedValue(new Error("Redis is down"));
    const res = await owner.patch(`/api/issues/${issue.id}`).send({ status: "IGNORED" });
    expect(publish).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("IGNORED");
  });

  it("does not change or announce another user's issue", async () => {
    const issue = await createIssue(await createProject());
    const publish = vi.spyOn(redis, "publish");
    expect((await stranger.patch(`/api/issues/${issue.id}`).send({ status: "RESOLVED" })).status).toBe(404);
    expect((await owner.patch(`/api/issues/${randomUUID()}`).send({ status: "RESOLVED" })).status).toBe(404);
    expect((await owner.patch("/api/issues/not-a-uuid").send({ status: "RESOLVED" })).status).toBe(404);
    expect(publish).not.toHaveBeenCalled();
    expect((await owner.get(`/api/issues/${issue.id}`)).body.status).toBe("UNRESOLVED");
  });

  it("rejects an unknown or missing status", async () => {
    const issue = await createIssue(await createProject());
    expect((await owner.patch(`/api/issues/${issue.id}`).send({ status: "OPEN" })).status).toBe(400);
    expect((await owner.patch(`/api/issues/${issue.id}`)).status).toBe(400);
  });
});

it("requires login on every issue route", async () => {
  const id = randomUUID();
  expect((await request(app).get(`/api/projects/${id}/issues`)).status).toBe(401);
  expect((await request(app).get(`/api/issues/${id}`)).status).toBe(401);
  expect((await request(app).patch(`/api/issues/${id}`).send({ status: "RESOLVED" })).status).toBe(401);
});
