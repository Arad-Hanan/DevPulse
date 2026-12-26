import { randomUUID } from "node:crypto";
import { eventPageSchema } from "@devpulse/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

let owner: Awaited<ReturnType<typeof loggedInAgent>>;
let projectId: string;

beforeAll(async () => {
  owner = await loggedInAgent();
  projectId = (await owner.post("/api/projects").send({ name: "Shop" })).body.id;
});
afterAll(closeConnections);

const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms);

async function createIssueWithEvents(events: Partial<Prisma.EventCreateManyInput>[]) {
  const issue = await prisma.issue.create({
    data: { projectId, fingerprint: randomUUID(), title: "TypeError", firstSeen: at(0), lastSeen: at(0) },
  });
  const rows = events.map((event) => ({
    id: randomUUID() as string,
    issueId: issue.id,
    message: "x is undefined",
    timestamp: at(0),
    ...event,
  }));
  await prisma.event.createMany({ data: rows });
  return { issueId: issue.id, rows };
}

describe("GET /api/issues/:issueId/events", () => {
  it("returns every field, with null for missing ones", async () => {
    const payload = { user: { id: 7 }, tags: ["a", "b"], ok: true };
    const { issueId, rows } = await createIssueWithEvents([
      { timestamp: at(2), stackTrace: "at main.js:1", browser: "Firefox", url: "https://example.com", payload },
      { timestamp: at(1) },
    ]);
    await createIssueWithEvents([{}]);

    const res = await owner.get(`/api/issues/${issueId}/events`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: rows[0]!.id,
          issueId,
          message: "x is undefined",
          stackTrace: "at main.js:1",
          browser: "Firefox",
          url: "https://example.com",
          payload,
          environment: null,
          release: null,
          timestamp: "2026-01-01T00:00:00.002Z",
        },
        {
          id: rows[1]!.id,
          issueId,
          message: "x is undefined",
          stackTrace: null,
          browser: null,
          url: null,
          payload: null,
          environment: null,
          release: null,
          timestamp: "2026-01-01T00:00:00.001Z",
        },
      ],
      nextCursor: null,
    });
  });

  it("pages through equal and neighbouring timestamps without skipping or repeating", async () => {
    const { issueId, rows } = await createIssueWithEvents(
      Array.from({ length: 23 }, (_, i) => ({ timestamp: i < 15 ? at(500) : at(490 + i) })),
    );
    const expected = rows.sort((a, b) => Number(b.timestamp) - Number(a.timestamp) || (a.id < b.id ? 1 : -1));

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await owner.get(`/api/issues/${issueId}/events`).query({ limit: 4, ...(cursor && { cursor }) });
      const page = eventPageSchema.parse(res.body);
      seen.push(...page.items.map((event) => event.id));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 100);
    expect(seen).toEqual(expected.map((event) => event.id));
  });

  it("rejects an invalid cursor or limit", async () => {
    const { issueId } = await createIssueWithEvents([]);
    expect((await owner.get(`/api/issues/${issueId}/events`).query({ cursor: "garbage" })).status).toBe(400);
    expect((await owner.get(`/api/issues/${issueId}/events`).query({ limit: 101 })).status).toBe(400);
  });

  it("returns 404 for another user's, missing or malformed issue, and 401 without login", async () => {
    const { issueId } = await createIssueWithEvents([{}]);
    const stranger = await loggedInAgent();
    expect((await stranger.get(`/api/issues/${issueId}/events`)).status).toBe(404);
    expect((await owner.get(`/api/issues/${randomUUID()}/events`)).status).toBe(404);
    expect((await owner.get("/api/issues/not-a-uuid/events")).status).toBe(404);
    expect((await request(app).get(`/api/issues/${issueId}/events`)).status).toBe(401);
  });
});
