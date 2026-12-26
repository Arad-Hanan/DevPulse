import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { getIssueStats, getProjectStats } from "../src/modules/stats/stats.service.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

afterAll(closeConnections);

let agent: Awaited<ReturnType<typeof loggedInAgent>>;
let ownerId: string;
let projectId: string;
beforeAll(async () => {
  agent = await loggedInAgent();
  ownerId = (await agent.get("/api/auth/me")).body.id;
  projectId = (await agent.post("/api/projects").send({ name: "Stats" })).body.id;
});

async function issueWithEvents(timestamps: string[]) {
  const time = new Date(timestamps[0]!);
  const issue = await prisma.issue.create({
    data: {
      projectId, fingerprint: randomUUID(), title: "x", firstSeen: time, lastSeen: time,
      events: { create: timestamps.map((timestamp) => ({ id: randomUUID(), message: "x", timestamp })) },
    },
  });
  return issue.id;
}
const nonZero = (stats: { buckets: { start: string; count: number }[] }) =>
  stats.buckets.filter((bucket) => bucket.count > 0).map((bucket) => [bucket.start, bucket.count]);

describe("event counts", () => {
  it("counts per hour, with zeros, and leaves out older events", async () => {
    const issueId = await issueWithEvents([
      "2025-06-10T12:00:00.000Z", "2025-06-10T12:29:59.999Z", "2025-06-10T11:59:59.999Z",
      "2025-06-09T13:00:00.000Z", "2025-06-09T12:59:59.999Z",
    ]);
    const stats = await getIssueStats(ownerId, issueId, { period: "24h", timeZone: "UTC", now: new Date("2025-06-10T12:30:00Z") });
    expect(stats.buckets).toHaveLength(24);
    expect(nonZero(stats)).toEqual([
      ["2025-06-09T13:00:00.000Z", 1], ["2025-06-10T11:00:00.000Z", 1], ["2025-06-10T12:00:00.000Z", 2],
    ]);
  });

  it("starts days at midnight in the reader's time zone, also when clocks change", async () => {
    // Clocks in Jerusalem moved forward on 28 March 2025, so midnight went from 22:00 to 21:00 UTC.
    const issueId = await issueWithEvents(["2025-03-27T21:59:59Z", "2025-03-27T22:00:00Z", "2025-03-28T20:59:59Z", "2025-03-28T21:00:00Z"]);
    const stats = await getIssueStats(ownerId, issueId, { period: "7d", timeZone: "Asia/Jerusalem", now: new Date("2025-03-30T12:00:00Z") });
    expect(stats.buckets).toHaveLength(7);
    expect(nonZero(stats)).toEqual([
      ["2025-03-26T22:00:00.000Z", 1], ["2025-03-27T22:00:00.000Z", 2], ["2025-03-28T21:00:00.000Z", 1],
    ]);
  });

  it("counts every day around a clock change at midnight", async () => {
    // In Cairo, 24 April 2026 started at 01:00.
    const hours = Array.from({ length: 9 * 24 }, (_, hour) => new Date(Date.UTC(2026, 3, 18, 22 + hour)).toISOString());
    const issueId = await issueWithEvents(hours);
    const counts = async (now: string) => {
      const stats = await getIssueStats(ownerId, issueId, { period: "7d", timeZone: "Africa/Cairo", now: new Date(now) });
      return stats.buckets.map((bucket) => bucket.count);
    };
    expect(await counts("2026-04-24T15:00:00Z")).toEqual([0, 24, 24, 24, 24, 24, 23]);
    expect(await counts("2026-04-27T15:00:00Z")).toEqual([24, 24, 24, 23, 24, 24, 24]);
  });

  it("adds up all issues of a project and nothing else", async () => {
    const now = new Date("2024-02-10T12:00:00Z");
    await Promise.all([issueWithEvents(["2024-02-10T01:00:00Z"]), issueWithEvents(["2024-02-10T02:00:00Z"])]);
    const other = await agent.post("/api/projects").send({ name: "Other" });
    const options = { period: "30d", timeZone: "UTC", now } as const;
    expect(nonZero(await getProjectStats(ownerId, projectId, options))).toEqual([["2024-02-10T00:00:00.000Z", 2]]);
    expect(nonZero(await getProjectStats(ownerId, other.body.id, options))).toEqual([]);
  });

  it("answers over HTTP, only to the owner, and refuses unknown time zones", async () => {
    const issueId = await issueWithEvents([new Date().toISOString()]);
    const url = `/api/issues/${issueId}/stats`;
    const res = await agent.get(`${url}?period=24h&timeZone=Asia/Jerusalem`);
    expect(res.body.buckets.at(-1).count).toBe(1);
    expect(res.body.retentionDays).toBeGreaterThan(0);
    for (const zone of ["Nowhere/City", "%2B03:00", "';--"]) {
      expect((await agent.get(`${url}?timeZone=${zone}`)).status).toBe(400);
    }
    expect((await agent.get(`${url}?period=1y`)).status).toBe(400);
    const stranger = await loggedInAgent();
    expect((await stranger.get(url)).status).toBe(404);
    expect((await stranger.get(`/api/projects/${projectId}/stats`)).status).toBe(404);
    expect((await request(app).get(url)).status).toBe(401);
  });
});

it("searches titles without regard to case, and takes wildcards literally", async () => {
  const { id } = (await agent.post("/api/projects").send({ name: "Search" })).body;
  const time = new Date();
  await prisma.issue.createMany({
    data: ["TypeError: Cart is empty", "Discount 50% failed", "Discount 500 failed", "a_b", "axb", "C:\\temp"].map((title) => ({
      projectId: id, title, fingerprint: title, firstSeen: time, lastSeen: time,
    })),
  });
  const search = async (text: string) => {
    const res = await agent.get(`/api/projects/${id}/issues`).query({ search: text, status: "UNRESOLVED" });
    return res.body.items.map((item: { title: string }) => item.title);
  };
  expect(await search("cart IS")).toEqual(["TypeError: Cart is empty"]);
  expect(await search("50%")).toEqual(["Discount 50% failed"]);
  expect(await search("a_b")).toEqual(["a_b"]);
  expect(await search("C:\\t")).toEqual(["C:\\temp"]);
  expect(await search("  ")).toHaveLength(6);
  expect(await search("a\0_b")).toEqual(["a_b"]);
});
