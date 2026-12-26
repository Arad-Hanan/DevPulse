import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import type { EventJob } from "../src/queue/event-queue.js";
import { saveEvent } from "../src/workers/save-event.js";
import { createProject } from "./alerts-helpers.js";
import { closeConnections } from "./helpers.js";

afterAll(closeConnections);

let projectId: string;
beforeEach(async () => {
  projectId = (await createProject()).id;
});

const job = (message = "boom"): EventJob => ({
  id: randomUUID(),
  projectId,
  event: { type: "TypeError", message, timestamp: "2026-01-02T00:00:00.000Z" },
});
const addRule = (data: { onNew?: boolean; onReturned?: boolean; enabled?: boolean } = {}) =>
  prisma.alertRule.create({ data: { projectId, url: "http://127.0.0.1:1", secret: "s", ...data } });
const setStatus = (status: "RESOLVED" | "IGNORED") => prisma.issue.updateMany({ where: { projectId }, data: { status } });
const alerts = async () => {
  const rows = await prisma.alertDelivery.findMany({ where: { rule: { projectId } }, orderBy: { createdAt: "asc" } });
  return rows.map(({ reason }) => reason);
};

describe("alerts for a saved event", () => {
  it("are created once when an issue is new and once each time it returns", async () => {
    await addRule();
    for (let i = 0; i < 3; i++) await saveEvent(job());
    expect(await alerts()).toEqual(["NEW"]);
    for (let i = 0; i < 2; i++) {
      await setStatus("RESOLVED");
      await saveEvent(job());
      await saveEvent(job());
    }
    expect(await alerts()).toEqual(["NEW", "RETURNED", "RETURNED"]);
  });

  it("are created once when many events arrive together", async () => {
    await addRule();
    await Promise.all(Array.from({ length: 20 }, () => saveEvent(job())));
    expect(await alerts()).toEqual(["NEW"]);
    await setStatus("RESOLVED");
    await Promise.all(Array.from({ length: 20 }, () => saveEvent(job())));
    expect(await alerts()).toEqual(["NEW", "RETURNED"]);
    expect(await prisma.issue.findFirst({ where: { projectId } })).toMatchObject({ count: 40, status: "UNRESOLVED" });
  });

  it("go to each rule that is on and has the reason", async () => {
    const [both, onlyNew, onlyReturned] = await Promise.all([
      addRule(),
      addRule({ onReturned: false }),
      addRule({ onNew: false }),
      addRule({ enabled: false }),
    ]);
    const other = await createProject();
    await prisma.alertRule.create({ data: { projectId: other.id, url: "http://127.0.0.1:1", secret: "s" } });
    await saveEvent(job());
    await setStatus("RESOLVED");
    await saveEvent(job());
    const rows = await prisma.alertDelivery.findMany({ where: { issue: { projectId } } });
    expect(rows.map(({ ruleId, reason }) => `${reason} ${ruleId}`).sort()).toEqual(
      [`NEW ${both.id}`, `NEW ${onlyNew.id}`, `RETURNED ${both.id}`, `RETURNED ${onlyReturned.id}`].sort(),
    );
  });

  it("are not created for ignored issues", async () => {
    await saveEvent(job());
    await addRule();
    await setStatus("IGNORED");
    await saveEvent(job());
    expect(await alerts()).toEqual([]);
  });

  it("are not created again when a job runs again", async () => {
    await addRule();
    const same = job();
    await Promise.all([saveEvent(same), saveEvent(same), saveEvent(same)]);
    expect(await alerts()).toEqual(["NEW"]);
    await setStatus("RESOLVED");
    expect(await saveEvent(same)).toEqual({ status: "duplicate" });
    expect(await saveEvent({ ...same, event: { ...same.event, type: "RangeError" } })).toEqual({ status: "duplicate" });
    expect(await alerts()).toEqual(["NEW"]);
    expect(await prisma.issue.findMany({ where: { projectId } })).toMatchObject([{ status: "RESOLVED", count: 1 }]);
  });

  it("do not stop the event from being saved when the rule is being deleted", async () => {
    const rule = await addRule();
    let saving: ReturnType<typeof saveEvent>;
    await prisma.$transaction(async (tx) => {
      await tx.alertRule.delete({ where: { id: rule.id } });
      saving = saveEvent(job());
      await vi.waitFor(async () => {
        const [row] = await prisma.$queryRaw<[{ waiting: number }]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%INSERT INTO "AlertDelivery"%'`;
        expect(row.waiting).toBe(1);
      });
    });
    expect(await saving!).toMatchObject({ status: "saved" });
  });
});
