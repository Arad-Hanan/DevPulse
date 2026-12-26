import { setTimeout as sleep } from "node:timers/promises";
import { Prisma } from "../generated/prisma/client.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { TURNED_OFF } from "../modules/alerts/alerts.service.js";
import { alertBody } from "../modules/alerts/message.js";
import { sendWebhook, type WebhookFailure } from "../modules/alerts/webhook.js";
import type { RunningWorkers } from "./index.js";

const MINUTE_MS = 60_000;
/** Alerts that one worker sends at the same time, at most one for each rule. */
const MAX_ACTIVE = 50;
/** So that one user's slow receivers cannot take all places. Also fewer than Node's 4 threads for name lookups. */
const MAX_ACTIVE_PER_OWNER = 3;
/** A receiver that keeps asking to wait is only listened to for so long. */
const MAX_WAIT_HOURS = 24;
const CLEAN_BATCH = 1_000;

const defaults = {
  pollMs: 1_000,
  errorPauseMs: 5_000,
  cleanIntervalMs: 60 * MINUTE_MS,
  /** Much longer than one request. After a crash, another worker sends the alert once this has passed. */
  leaseMs: MINUTE_MS,
  /** An alert has one attempt more than there are delays. */
  retryDelaysMs: [10_000, MINUTE_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 120 * MINUTE_MS],
  /** Time between two alerts of one rule. Slack accepts about one a second. */
  gapMs: 2_000,
  /** Moves this worker into the future, so that tests can have alerts that no other worker sees yet. */
  clockOffsetMs: 0,
};
export type AlertOptions = Partial<typeof defaults>;

/** The database clock, so that workers on different machines agree on when a claim ends. */
const after = (ms: number) => Prisma.sql`now() + ${ms}::float8 * interval '1 millisecond'`;

/** Sends the alerts that wait in AlertDelivery. Any number of workers can run this at the same time. */
export function startAlerts(options: AlertOptions = {}): RunningWorkers {
  const { pollMs, errorPauseMs, cleanIntervalMs, leaseMs, retryDelaysMs, gapMs, clockOffsetMs } = {
    ...defaults,
    ...options,
  };
  const stop = new AbortController();
  const active = new Map<string, { ownerId: string; done: Promise<void> }>();
  /** Rules that have to wait before their next alert, with the end of the wait. */
  const waiting = new Map<string, number>();
  let nextCleanAt = 0;

  async function runUntilStopped() {
    while (!stop.signal.aborted) {
      let pauseMs = pollMs;
      try {
        await startDueRules();
        if (performance.now() >= nextCleanAt) {
          const deleted = await deleteFinished();
          if (deleted < CLEAN_BATCH) nextCleanAt = performance.now() + cleanIntervalMs;
        }
      } catch (err) {
        logger.error({ err }, "Could not check for alerts, trying again soon");
        pauseMs = errorPauseMs;
      }
      await pause(pauseMs, stop.signal);
    }
  }

  async function startDueRules() {
    for (const [ruleId, end] of waiting) if (end <= performance.now()) waiting.delete(ruleId);
    const activeOf = (ownerId: string) => [...active.values()].filter((rule) => rule.ownerId === ownerId).length;
    const busyOwners = [...new Set(Array.from(active.values(), ({ ownerId }) => ownerId))].filter(
      (ownerId) => activeOf(ownerId) >= MAX_ACTIVE_PER_OWNER,
    );
    // Every owner's first rule comes before anyone's second, however long the others have been waiting.
    const due = await prisma.$queryRaw<{ ruleId: string; ownerId: string }[]>`
      SELECT "ruleId", "ownerId" FROM (
        SELECT "ruleId", since, "ownerId", row_number() OVER (PARTITION BY "ownerId" ORDER BY since) AS place FROM (
          SELECT "ruleId", min("nextAttemptAt") AS since FROM "AlertDelivery"
          WHERE status = 'PENDING' AND "nextAttemptAt" <= ${after(clockOffsetMs)}
            AND "ruleId" <> ALL(${[...active.keys(), ...waiting.keys()]}::uuid[])
          GROUP BY "ruleId"
        ) AS due
        JOIN "AlertRule" AS rule ON rule.id = due."ruleId"
        JOIN "Project" AS project ON project.id = rule."projectId"
        WHERE "ownerId" <> ALL(${busyOwners}::uuid[])
      ) AS places
      WHERE place <= ${MAX_ACTIVE_PER_OWNER}
      ORDER BY place, since LIMIT ${MAX_ACTIVE}`;
    for (const { ruleId, ownerId } of due) {
      if (active.size >= MAX_ACTIVE) return;
      if (activeOf(ownerId) >= MAX_ACTIVE_PER_OWNER) continue;
      const done = sendNextAlert(ruleId)
        .catch((err) => {
          logger.error({ err, ruleId }, "Could not process an alert, trying again soon");
          waiting.set(ruleId, performance.now() + errorPauseMs);
        })
        .finally(() => active.delete(ruleId));
      active.set(ruleId, { ownerId, done });
    }
  }

  const waitKey = (ruleId: string) => `alerts:wait:${ruleId}`;

  /** Sends one alert and then gives its place away, so that a rule with many alerts does not keep it. */
  async function sendNextAlert(ruleId: string) {
    // In Redis, because all workers share the gap between the alerts of a rule.
    if (await redis.set(waitKey(ruleId), "", "PX", gapMs, "NX")) {
      const claimed = await claim(ruleId);
      if (claimed) await deliver(claimed);
    }
    const left = await redis.pttl(waitKey(ruleId));
    if (left > 0) waiting.set(ruleId, performance.now() + left);
  }

  const wait = (ruleId: string, ms: number) => redis.set(waitKey(ruleId), "", "PX", ms);

  /** Counts the attempt before it is made, so that an alert which crashes its worker is not tried forever. */
  async function claim(ruleId: string): Promise<Claim | undefined> {
    const [claimed] = await prisma.$queryRaw<Claim[]>`
      UPDATE "AlertDelivery" SET attempts = attempts + 1, "nextAttemptAt" = ${after(clockOffsetMs + leaseMs)}
      WHERE id = (
        SELECT id FROM "AlertDelivery"
        WHERE "ruleId" = ${ruleId}::uuid AND status = 'PENDING' AND "nextAttemptAt" <= ${after(clockOffsetMs)}
        ORDER BY "nextAttemptAt", id LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, attempts`;
    return claimed;
  }

  async function deliver(claimed: Claim) {
    const delivery = await prisma.alertDelivery.findUnique({
      where: { id: claimed.id },
      include: {
        rule: { include: { project: { select: { id: true, name: true } } } },
        issue: { select: { id: true, title: true, count: true } },
      },
    });
    // Deleted, or turned off since the claim.
    if (delivery?.status !== "PENDING") return;
    const { id, reason, issue, rule, createdAt } = delivery;
    if (!rule.enabled) return recordFailure(claimed, TURNED_OFF, undefined);
    if (claimed.attempts > retryDelaysMs.length + 1) {
      return recordFailure(claimed, "Sending was interrupted too many times", undefined);
    }

    const body = alertBody({ deliveryId: id, reason, project: rule.project, issue });
    const failure = await sendWebhook({ url: rule.url, secret: rule.secret, deliveryId: id, body });
    if (failure?.retryAfterMs !== undefined) {
      await wait(rule.id, failure.retryAfterMs);
      if (Date.now() - createdAt.getTime() < MAX_WAIT_HOURS * 60 * MINUTE_MS) return postpone(claimed, failure);
    }
    if (failure) return recordFailure(claimed, failure.message, retryDelaysMs[claimed.attempts - 1]);
    // Recorded whatever happened to the row meanwhile, because the alert did arrive.
    await prisma.alertDelivery.updateMany({
      where: { id },
      data: { status: "SENT", sentAt: new Date(), lastError: null },
    });
  }

  /** Changes nothing when the claim ended and another worker took over. */
  async function recordFailure({ id, attempts }: Claim, error: string, retryInMs: number | undefined) {
    await prisma.$executeRaw`
      UPDATE "AlertDelivery" SET
        "lastError" = ${error},
        status = ${retryInMs === undefined ? "FAILED" : "PENDING"}::"AlertDeliveryStatus",
        "nextAttemptAt" = ${after(clockOffsetMs + (retryInMs ?? 0))}
      WHERE id = ${id}::uuid AND attempts = ${attempts} AND status = 'PENDING'`;
  }

  /** Being asked to wait is not a failed attempt. */
  async function postpone({ id, attempts }: Claim, { message, retryAfterMs }: WebhookFailure) {
    await prisma.$executeRaw`
      UPDATE "AlertDelivery" SET
        "lastError" = ${message}, attempts = attempts - 1, "nextAttemptAt" = ${after(clockOffsetMs + (retryAfterMs ?? 0))}
      WHERE id = ${id}::uuid AND attempts = ${attempts} AND status = 'PENDING'`;
  }

  const stopped = runUntilStopped();
  return {
    close: async () => {
      stop.abort();
      await stopped;
      await Promise.all(Array.from(active.values(), ({ done }) => done));
    },
  };
}

interface Claim {
  id: string;
  attempts: number;
}

/** Deletes a batch of alerts that ended 30 days ago. `nextAttemptAt` is close to their last attempt and has an index. */
function deleteFinished(): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "AlertDelivery" WHERE id IN (
      SELECT id FROM "AlertDelivery"
      WHERE status IN ('SENT', 'FAILED') AND "nextAttemptAt" < now() - interval '30 days'
      LIMIT ${CLEAN_BATCH} FOR UPDATE SKIP LOCKED
    )`;
}

/** Ends early when stopped. */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch(() => {});
}
