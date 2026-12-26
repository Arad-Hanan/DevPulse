import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import type { EventJob } from "../src/queue/event-queue.js";
import { issueTitle, saveEvent } from "../src/workers/save-event.js";
import { closeConnections, uniqueEmail } from "./helpers.js";

afterAll(closeConnections);

let projectId: string;
beforeEach(async () => {
  const project = await prisma.project.create({
    data: { name: "Shop", apiKey: randomUUID(), owner: { create: { email: uniqueEmail(), passwordHash: "x" } } },
  });
  projectId = project.id;
});

const job = (event: Partial<EventJob["event"]> = {}): EventJob => ({
  id: randomUUID(),
  projectId,
  event: { type: "TypeError", message: "boom", timestamp: "2026-01-02T00:00:00.000Z", ...event },
});

const onlyIssue = async () => {
  const issues = await prisma.issue.findMany({ where: { projectId }, include: { _count: { select: { events: true } } } });
  expect(issues).toHaveLength(1);
  const { _count, ...issue } = issues[0]!;
  return { ...issue, events: _count.events };
};

describe("saving an event", () => {
  it("stores everything that was reported", async () => {
    const event = {
      message: "boom",
      stackTrace: "Error: boom",
      browser: "Firefox",
      url: "https://a.com",
      environment: "production",
      release: "1.2.0",
      payload: { cart: [1, null, { a: "b" }] },
    };
    const reported = job(event);
    const result = await saveEvent(reported);
    const issue = await onlyIssue();
    expect(result).toEqual({ status: "saved", issueId: issue.id });
    expect(issue).toMatchObject({ title: "TypeError: boom", status: "UNRESOLVED", count: 1, events: 1 });
    expect(await prisma.event.findUniqueOrThrow({ where: { id: reported.id } })).toEqual({
      ...event,
      id: reported.id,
      issueId: issue.id,
      timestamp: new Date("2026-01-02T00:00:00.000Z"),
    });
  });

  it("counts a job once when it runs again", async () => {
    const same = job();
    await saveEvent(same);
    await prisma.issue.updateMany({ where: { projectId }, data: { status: "RESOLVED" } });
    expect(await saveEvent(same)).toEqual({ status: "duplicate" });
    expect(await onlyIssue()).toMatchObject({ count: 1, events: 1, status: "RESOLVED" });
  });

  it("counts a job once when its runs overlap", async () => {
    const jobs = Array.from({ length: 5 }, () => job());
    const results = await Promise.all([...jobs, ...jobs, ...jobs].map(saveEvent));
    expect(results.filter((result) => result.status === "saved")).toHaveLength(5);
    expect(await onlyIssue()).toMatchObject({ count: 5, events: 5 });
  });

  it("leaves no empty issue when a repeated job gets a different fingerprint", async () => {
    const first = job();
    await saveEvent(first);
    await saveEvent({ ...first, event: { ...first.event, type: "RangeError" } });
    expect(await onlyIssue()).toMatchObject({ count: 1, events: 1 });
  });

  it("keeps the first and last time right when events arrive out of order", async () => {
    for (const day of ["05", "03", "09", "07"]) await saveEvent(job({ timestamp: `2026-01-${day}T00:00:00.000Z` }));
    expect(await onlyIssue()).toMatchObject({
      count: 4,
      firstSeen: new Date("2026-01-03T00:00:00.000Z"),
      lastSeen: new Date("2026-01-09T00:00:00.000Z"),
    });
  });

  it.each([
    ["RESOLVED", "UNRESOLVED"],
    ["IGNORED", "IGNORED"],
  ] as const)("turns a %s issue into %s", async (before, after) => {
    await saveEvent(job());
    await prisma.issue.updateMany({ where: { projectId }, data: { status: before } });
    await saveEvent(job());
    expect(await onlyIssue()).toMatchObject({ count: 2, status: after });
  });

  it("saves nothing for a deleted project", async () => {
    await prisma.project.delete({ where: { id: projectId } });
    expect(await saveEvent(job())).toEqual({ status: "project-deleted" });
  });
});

describe("issue title", () => {
  it.each([
    ["TypeError", "x is null", "TypeError: x is null"],
    ["TypeError", "TypeError: x is null", "TypeError: x is null"],
    ["Type", "TypeError: x is null", "Type: TypeError: x is null"],
    ["Error", "", "Error"],
    ["", "", "Unknown error"],
    ["Error", "one\n  two", "Error: one two"],
  ])("%j and %j give %j", (type, message, title) => expect(issueTitle(type, message)).toBe(title));

  it("is cut without breaking an emoji", () => {
    const title = issueTitle("E", "a".repeat(196) + "😀😀");
    expect(title).toBe("E: " + "a".repeat(196));
  });
});

it("remembers each environment of an issue once, up to a limit", async () => {
  const environments = async (issueId: string) =>
    (await prisma.issue.findUniqueOrThrow({ where: { id: issueId } })).environments;
  const message = `environments ${randomUUID()}`;
  const save = async (environment?: string) => {
    const result = await saveEvent(job({ message, environment, release: "1.2.0" }));
    if (result.status !== "saved") throw new Error(result.status);
    return result.issueId;
  };
  const issueId = await save();
  expect(await environments(issueId)).toEqual([]);
  for (const name of ["production", "staging", "production", undefined]) await save(name);
  expect(await environments(issueId)).toEqual(["production", "staging"]);
  expect(await prisma.event.count({ where: { issueId, environment: "production", release: "1.2.0" } })).toBe(2);
  for (let i = 0; i < 25; i++) await save(`preview-${i}`);
  expect(await environments(issueId)).toHaveLength(20);
});
