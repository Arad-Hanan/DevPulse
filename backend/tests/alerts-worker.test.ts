import { spawn } from "node:child_process";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { startAlerts, type AlertOptions } from "../src/workers/alerts.js";
import type { RunningWorkers } from "../src/workers/index.js";
import { createIssue, createProject, startReceiver } from "./alerts-helpers.js";
import { closeConnections } from "./helpers.js";

// Another test file runs the real worker on this database. The alerts here are due in 50 years,
// and only the workers started here live that far in the future.
const YEAR_MS = 365 * 24 * 60 * 60 * 1_000;
const DUE = new Date(Date.now() + 50 * YEAR_MS);
const options = { clockOffsetMs: 51 * YEAR_MS, pollMs: 20, errorPauseMs: 20, retryDelaysMs: [0, 0], gapMs: 5 };

afterAll(closeConnections);

let projectId: string;
let issueId: string;
const closers: (() => unknown)[] = [];
beforeEach(async () => {
  projectId = (await createProject()).id;
  issueId = (await createIssue(projectId)).id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
  await prisma.project.delete({ where: { id: projectId } });
});

const receive = async (...args: Parameters<typeof startReceiver>) => {
  const receiver = await startReceiver(...args);
  closers.push(receiver.close);
  return receiver;
};
const start = (extra: AlertOptions = {}): RunningWorkers => {
  const worker = startAlerts({ ...options, ...extra });
  closers.push(worker.close);
  return worker;
};
const addRule = (url: string, data = {}) =>
  prisma.alertRule.create({ data: { projectId, url, secret: "secret", ...data } });
const addAlerts = (ruleId: string, count = 1, data = {}) =>
  prisma.alertDelivery.createManyAndReturn({
    data: Array.from({ length: count }, () => ({ ruleId, issueId, reason: "NEW" as const, nextAttemptAt: DUE, ...data })),
  });
const rows = (ruleId: string) => prisma.alertDelivery.findMany({ where: { ruleId } });
const count = (ruleId: string, status: "PENDING" | "SENT" | "FAILED") =>
  prisma.alertDelivery.count({ where: { ruleId, status } });
const waitFor = (check: () => unknown) => vi.waitFor(check, { timeout: 15_000, interval: 20 });

describe("sending alerts", () => {
  it("sends a waiting alert once and records it", async () => {
    const receiver = await receive();
    const rule = await addRule(receiver.url);
    start();
    const [alert] = await addAlerts(rule.id);
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    expect(receiver.received).toHaveLength(1);
    expect(receiver.received[0]!.headers["x-devpulse-delivery"]).toBe(alert!.id);
    expect(receiver.received[0]!.body).toMatchObject({
      deliveryId: alert!.id,
      reason: "NEW",
      test: false,
      project: { id: projectId, name: "Shop" },
      issue: { id: issueId, title: "TypeError: boom", count: 3 },
    });
    expect(await rows(rule.id)).toMatchObject([{ attempts: 1, lastError: null, sentAt: expect.any(Date) }]);
  });

  it("sends each alert once when several workers run", async () => {
    const receiver = await receive();
    const rules = await Promise.all([addRule(receiver.url), addRule(receiver.url), addRule(receiver.url)]);
    for (const { id } of rules) await addAlerts(id, 20);
    for (let i = 0; i < 4; i++) start();
    for (const { id } of rules) await waitFor(async () => expect(await count(id, "SENT")).toBe(20));
    expect(receiver.received).toHaveLength(60);
    expect(new Set(receiver.received.map(({ body }) => body.deliveryId)).size).toBe(60);
  });

  it("does not let a slow receiver delay other rules", async () => {
    const slow = await receive(() => {});
    const fast = await receive();
    const slowRule = await addRule(slow.url);
    const fastRule = await addRule(fast.url);
    await addAlerts(slowRule.id, 5);
    start();
    await waitFor(() => expect(slow.received).toHaveLength(1));
    await addAlerts(fastRule.id, 5);
    await waitFor(async () => expect(await count(fastRule.id, "SENT")).toBe(5));
    expect(slow.received).toHaveLength(1);
    await slow.close();
  });
});

describe("failures", () => {
  it("are tried again", async () => {
    const receiver = await receive((_res, n) => (n < 3 ? 503 : 200));
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id);
    start();
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    expect(await rows(rule.id)).toMatchObject([{ attempts: 3, lastError: null }]);
    expect(new Set(receiver.received.map(({ body }) => body.deliveryId)).size).toBe(1);
  });

  it("end after the last attempt", async () => {
    const receiver = await receive(() => 404);
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id);
    start();
    await waitFor(async () => expect(await count(rule.id, "FAILED")).toBe(1));
    expect(receiver.received).toHaveLength(3);
    expect(await rows(rule.id)).toMatchObject([{ attempts: 3, lastError: "The server answered with status 404" }]);
  });

  it("wait longer after each attempt", async () => {
    const receiver = await receive(() => 500);
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 1, { attempts: 1 });
    const startedAt = Date.now() + options.clockOffsetMs;
    start({ retryDelaysMs: [1_000, 60_000, 120_000] });
    await waitFor(async () => expect(await rows(rule.id)).toMatchObject([{ status: "PENDING", lastError: expect.any(String) }]));
    const [row] = await rows(rule.id);
    const delay = row!.nextAttemptAt.getTime() - startedAt;
    expect(delay).toBeGreaterThan(55_000);
    expect(delay).toBeLessThan(80_000);
  });

  it("of the database or Redis only delay the alert", async () => {
    const receiver = await receive();
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id);
    vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("No database"));
    vi.spyOn(redis, "set").mockImplementationOnce(() => {
      throw new Error("Redis is down");
    });
    start();
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    expect(receiver.received).toHaveLength(1);
  });
});

describe("a worker that dies while sending", () => {
  it("leaves the alert to another worker", async () => {
    const receiver = await receive((_res, n) => (n === 1 ? undefined : 200));
    const rule = await addRule(receiver.url);
    const [alert] = await addAlerts(rule.id);
    const code = `const { startAlerts } = await import("./src/workers/alerts.ts");
      startAlerts(${JSON.stringify({ ...options, leaseMs: 3_000 })});`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { stdio: "ignore" });
    closers.push(() => child.kill("SIGKILL"));
    await waitFor(() => expect(receiver.received).toHaveLength(1));
    const exited = new Promise((resolve) => child.on("exit", resolve));
    child.kill("SIGKILL");
    await exited;
    expect(await rows(rule.id)).toMatchObject([{ status: "PENDING", attempts: 1 }]);

    start();
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    expect(receiver.received.map(({ body }) => body.deliveryId)).toEqual([alert!.id, alert!.id]);
    expect(await rows(rule.id)).toMatchObject([{ attempts: 2 }]);
  }, 30_000);

  it("is not followed by others forever", async () => {
    const receiver = await receive();
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 1, { attempts: 3 });
    start();
    await waitFor(async () => expect(await count(rule.id, "FAILED")).toBe(1));
    expect(receiver.received).toEqual([]);
  });

  it("cannot undo the result of the worker that took over", async () => {
    const receiver = await receive((res, n) => {
      if (n > 1) return 200;
      setTimeout(() => res.writeHead(500).end(), 1_000);
    });
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id);
    // The claim of the first ends long before its request does.
    const first = start({ leaseMs: 300 });
    await waitFor(() => expect(receiver.received).toHaveLength(1));
    const closing = first.close();
    start();
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    await closing;
    expect(await rows(rule.id)).toMatchObject([{ status: "SENT", attempts: 2, lastError: null }]);
  });
});

describe("limits", () => {
  it("leaves a gap between the alerts of a rule, shared by all workers", async () => {
    const times: number[] = [];
    const receiver = await receive(() => (times.push(performance.now()), 200));
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 4);
    for (let i = 0; i < 3; i++) start({ gapMs: 300 });
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(4));
    for (let i = 1; i < 4; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThan(200);
  });

  it("waits as long as a receiver asks, without using up attempts", async () => {
    const times: number[] = [];
    const receiver = await receive((res, n) => {
      times.push(performance.now());
      if (n > 2) return 200;
      res.writeHead(429, { "retry-after": "1" }).end();
    });
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 3);
    start({ retryDelaysMs: [] });
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(3));
    expect(times).toHaveLength(5);
    expect(times[1]! - times[0]!).toBeGreaterThan(900);
    expect((await rows(rule.id)).map(({ attempts }) => attempts)).toEqual([1, 1, 1]);
  });

  it("gives up on a receiver that has asked to wait for a day", async () => {
    const receiver = await receive(() => 429);
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 1, { createdAt: new Date(Date.now() - 25 * 60 * 60_000) });
    start({ retryDelaysMs: [] });
    await waitFor(async () => expect(await count(rule.id, "FAILED")).toBe(1));
  });

  it("keeps places for others when one user's receivers never answer", async () => {
    const silent = await receive(() => {});
    const receiver = await receive();
    for (let i = 0; i < 8; i++) await addAlerts((await addRule(silent.url)).id, 3);
    start();
    await waitFor(() => expect(silent.received).toHaveLength(3));
    const other = await createProject();
    closers.push(() => prisma.project.delete({ where: { id: other.id } }));
    const rule = await prisma.alertRule.create({ data: { projectId: other.id, url: receiver.url, secret: "x" } });
    await prisma.alertDelivery.create({
      data: { ruleId: rule.id, issueId: (await createIssue(other.id)).id, reason: "NEW", nextAttemptAt: DUE },
    });
    await waitFor(async () => expect(await count(rule.id, "SENT")).toBe(1));
    expect(silent.received).toHaveLength(3);
    await silent.close();
  });

  it("sends nothing for a rule that is turned off or deleted", async () => {
    const receiver = await receive();
    const off = await addRule(receiver.url, { enabled: false });
    const deleted = await addRule(receiver.url);
    await addAlerts(off.id, 2);
    await addAlerts(deleted.id, 2);
    await prisma.alertRule.delete({ where: { id: deleted.id } });
    start();
    await waitFor(async () => expect(await count(off.id, "FAILED")).toBe(2));
    expect(receiver.received).toEqual([]);
  });

  it("deletes alerts that finished 30 days ago", async () => {
    const rule = await addRule("http://127.0.0.1:1");
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1_000);
    await addAlerts(rule.id, 1, { status: "SENT", nextAttemptAt: daysAgo(31) });
    await addAlerts(rule.id, 1, { status: "FAILED", nextAttemptAt: daysAgo(31) });
    const [recent] = await addAlerts(rule.id, 1, { status: "SENT", nextAttemptAt: daysAgo(29) });
    start();
    await waitFor(async () => expect((await rows(rule.id)).map(({ id }) => id)).toEqual([recent!.id]));
  });
});

describe("closing", () => {
  it("waits for the request in progress and starts no other", async () => {
    let answer!: () => void;
    const receiver = await receive((res) => {
      answer = () => res.writeHead(200).end();
    });
    const rule = await addRule(receiver.url);
    await addAlerts(rule.id, 2);
    const worker = start();
    await waitFor(() => expect(receiver.received).toHaveLength(1));
    const closing = worker.close();
    answer();
    await closing;
    expect(await count(rule.id, "SENT")).toBe(1);
    expect(await count(rule.id, "PENDING")).toBe(1);
    expect(receiver.received).toHaveLength(1);
  });

  it("is immediate when idle", async () => {
    const startedAt = performance.now();
    await startAlerts({ ...options, pollMs: 60_000 }).close();
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });
});
