import { randomUUID } from "node:crypto";
import { alertRuleSchema } from "@devpulse/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { createIssue, startReceiver } from "./alerts-helpers.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof loggedInAgent>>;

const url = "https://hooks.example.test/a";
let owner: Agent;
let stranger: Agent;
let projectId: string;
let alerts: string;

beforeAll(async () => {
  [owner, stranger] = await Promise.all([loggedInAgent(), loggedInAgent()]);
});
beforeEach(async () => {
  projectId = (await owner.post("/api/projects").send({ name: "Shop" })).body.id;
  alerts = `/api/projects/${projectId}/alerts`;
});
afterAll(closeConnections);

const create = async (body: object = {}) => {
  const res = await owner.post(alerts).send({ url, ...body });
  expect(res.status).toBe(201);
  return alertRuleSchema.parse(res.body);
};

describe("alert rules", () => {
  it("are created with a secret of their own and listed in order", async () => {
    const first = await create({ secret: "chosen by the user" });
    const second = await create({ onNew: false });
    expect(first).toMatchObject({ url, onNew: true, onReturned: true, enabled: true, lastDelivery: null });
    expect(first.secret).toMatch(/^[\w-]{43}$/);
    expect(second.secret).not.toBe(first.secret);
    expect((await owner.get(alerts)).body).toEqual([first, second]);
  });

  it("show their latest alert", async () => {
    const { id } = await create();
    const issue = await createIssue(projectId);
    const delivery = { ruleId: id, issueId: issue.id, reason: "NEW", status: "SENT" } as const;
    await prisma.alertDelivery.createMany({
      data: [
        { ...delivery, reason: "RETURNED", status: "FAILED", lastError: "Refused", createdAt: new Date("2026-02-02") },
        { ...delivery, createdAt: new Date("2026-02-01") },
      ],
    });
    const [rule] = alertRuleSchema.array().parse((await owner.get(alerts)).body);
    expect(rule!.lastDelivery).toEqual({
      reason: "RETURNED",
      status: "FAILED",
      error: "Refused",
      createdAt: "2026-02-02T00:00:00.000Z",
    });
  });

  it("can be changed and deleted", async () => {
    const rule = await create();
    const res = await owner.patch(`${alerts}/${rule.id}`).send({ url: `${url}/b`, enabled: false });
    expect(res.body).toEqual({ ...rule, url: `${url}/b`, enabled: false });
    expect((await owner.patch(`${alerts}/${rule.id}`).send({})).body).toEqual(res.body);
    expect((await owner.delete(`${alerts}/${rule.id}`)).status).toBe(204);
    expect((await owner.delete(`${alerts}/${rule.id}`)).status).toBe(404);
    expect((await owner.get(alerts)).body).toEqual([]);
  });

  it.each(["ftp://example.test", "javascript:alert(1)", "example.test", ""])("refuse the address %j", async (bad) => {
    expect((await owner.post(alerts).send({ url: bad })).status).toBe(400);
  });

  it("need at least one reason", async () => {
    expect((await owner.post(alerts).send({ url, onNew: false, onReturned: false })).status).toBe(400);
    const rule = await create({ onReturned: false });
    expect((await owner.patch(`${alerts}/${rule.id}`).send({ onNew: false })).status).toBe(400);
    expect((await owner.get(alerts)).body).toEqual([rule]);
  });

  it("keep one reason when both are turned off at the same time", async () => {
    const { id } = await create();
    const results = await Promise.all(
      [{ onNew: false }, { onReturned: false }].map((body) => owner.patch(`${alerts}/${id}`).send(body)),
    );
    expect(results.map((res) => res.status).sort()).toEqual([200, 400]);
  });

  it("are limited to 10 per project, also when created at the same time", async () => {
    const results = await Promise.all(Array.from({ length: 13 }, () => owner.post(alerts).send({ url })));
    expect(results.filter((res) => res.status === 201)).toHaveLength(10);
    expect(results.filter((res) => res.status === 409)).toHaveLength(3);
    expect((await owner.get(alerts)).body).toHaveLength(10);
  });

  it("drop the waiting alerts when turned off, so that they do not arrive later", async () => {
    const { id } = await create();
    const issue = await createIssue(projectId);
    // Far in the future, so that no worker of another test file takes it first.
    await prisma.alertDelivery.create({
      data: { ruleId: id, issueId: issue.id, reason: "NEW", nextAttemptAt: new Date("2200-01-01") },
    });
    const res = await owner.patch(`${alerts}/${id}`).send({ enabled: false });
    expect(res.body.lastDelivery).toMatchObject({ status: "FAILED", error: "The alert was turned off" });
  });
});

describe("access", () => {
  it("is refused to visitors", async () => {
    expect((await request(app).get(alerts)).status).toBe(401);
  });

  it("looks to others as if nothing exists", async () => {
    const rule = await create();
    const ownProject = (await stranger.post("/api/projects").send({ name: "Mine" })).body.id;
    for (const base of [alerts, `/api/projects/${ownProject}/alerts`]) {
      const responses = await Promise.all([
        stranger.patch(`${base}/${rule.id}`).send({ enabled: false }),
        stranger.delete(`${base}/${rule.id}`),
        stranger.post(`${base}/${rule.id}/test`),
      ]);
      expect(responses.map((res) => res.status)).toEqual([404, 404, 404]);
    }
    expect((await stranger.get(alerts)).status).toBe(404);
    expect((await stranger.post(alerts).send({ url })).status).toBe(404);
    expect((await owner.get(alerts)).body).toEqual([rule]);
  });

  it("gives 404 for ids that do not exist or make no sense, and for a rule of another project", async () => {
    const rule = await create();
    const other = (await owner.post("/api/projects").send({ name: "Other" })).body.id;
    for (const path of [`${alerts}/${randomUUID()}`, `${alerts}/x`, `/api/projects/${other}/alerts/${rule.id}`]) {
      expect((await owner.patch(path).send({ enabled: false })).status).toBe(404);
      expect((await owner.delete(path)).status).toBe(404);
    }
    expect((await owner.get("/api/projects/x/alerts")).status).toBe(404);
  });
});

describe("the test button", () => {
  it("sends a sample at once, also for a rule that is turned off", async () => {
    const receiver = await startReceiver();
    const rule = await create({ url: receiver.url, enabled: false });
    const res = await owner.post(`${alerts}/${rule.id}/test`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, error: null });
    expect(receiver.received).toHaveLength(1);
    expect(receiver.received[0]!.body).toMatchObject({ test: true, project: { id: projectId, name: "Shop" } });
    await receiver.close();
  });

  it("reports a failure without the answer of the server", async () => {
    const receiver = await startReceiver((res) => void res.writeHead(500).end("internal secret"));
    const rule = await create({ url: receiver.url });
    const res = await owner.post(`${alerts}/${rule.id}/test`);
    expect(res.body).toEqual({ ok: false, error: "The server answered with status 500" });
    await receiver.close();
  });

  it("does not reach private addresses when they are not allowed", async () => {
    const receiver = await startReceiver();
    const rule = await create({ url: receiver.url });
    vi.spyOn(env, "ALERTS_ALLOW_PRIVATE_ADDRESSES", "get").mockReturnValue(false);
    const res = await owner.post(`${alerts}/${rule.id}/test`);
    vi.restoreAllMocks();
    expect(res.body).toEqual({ ok: false, error: "The address is not on the public internet" });
    expect(receiver.received).toEqual([]);
    await receiver.close();
  });

  it("is limited", async () => {
    const agent = await loggedInAgent();
    const path = `${alerts}/${randomUUID()}/test`;
    const responses = await Promise.all(Array.from({ length: 11 }, () => agent.post(path)));
    expect(responses.filter((res) => res.status === 429)).toHaveLength(1);
  });
});
