import { setTimeout as sleep } from "node:timers/promises";
import { Prisma } from "../generated/prisma/client.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";
import { TURNED_OFF } from "../modules/alerts/alerts.service.js";
import { alertBody } from "../modules/alerts/message.js";
import { sendWebhook } from "../modules/alerts/webhook.js";
import type { RunningWorkers } from "./index.js";

const MINUTE_MS = 60_000;
/** Rules that one worker serves at the same time. Each rule sends one alert after the other. */
const MAX_ACTIVE_RULES = 50;
const CLEAN_BATCH = 1_000;

const defaults = {
  pollMs: 1_000,
  errorPauseMs: 5_000,
  cleanIntervalMs: 60 * MINUTE_MS,
  /** Much longer than one request. After a crash, another worker sends the alert once this has passed. */
  leaseMs: MINUTE_MS,
  /** An alert has one attempt more than there are delays. */
  retryDelaysMs: [10_000, MINUTE_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 120 * MINUTE_MS],
  maxPerMinute: 30,
  /** Moves this worker into the future, so that tests can have alerts that no other worker sees yet. */
  clockOffsetMs: 0,
};
export type AlertOptions = Partial<typeof defaults>;

/** The database clock, so that workers on different machines agree on when a claim ends. */
const after = (ms: number) => Prisma.sql`now() + ${ms}::float8 * interval '1 millisecond'`;

/** Sends the alerts that wait in AlertDelivery. Any number of workers can run this at the same time. */
export function startAlerts(options: AlertOptions = {}): RunningWorkers {
  const { pollMs, errorPauseMs, cleanIntervalMs, leaseMs, retryDelaysMs, maxPerMinute, clockOffsetMs } = {
    ...defaults,
    ...options,
  };
  const stop = new AbortController();
  const active = new Map<string, Promise<void>>();
  /** Rules that have used up a minute, with the number of that minute. */
  const limited = new Map<string, number>();
  let nextCleanAt = 0;

  const currentMinute = () => Math.floor(Date.now() / MINUTE_MS);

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
    for (const [ruleId, minute] of limited) if (minute !== currentMinute()) limited.delete(ruleId);
    const free = MAX_ACTIVE_RULES - active.size;
    if (free === 0) return;
    const due = await prisma.$queryRaw<{ ruleId: string }[]>`
      SELECT DISTINCT "ruleId" FROM "AlertDelivery"
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${after(clockOffsetMs)}
        AND "ruleId" <> ALL(${[...active.keys(), ...limited.keys()]}::uuid[])
      LIMIT ${free}`;
    for (const { ruleId } of due) {
      active.set(
        ruleId,
        sendDueAlerts(ruleId)
          .catch(async (err) => {
            logger.error({ err, ruleId }, "Could not process the alerts of a rule, trying again soon");
            await pause(errorPauseMs, stop.signal);
          })
          .finally(() => active.delete(ruleId)),
      );
    }
  }

  async function sendDueAlerts(ruleId: string) {
    while (!stop.signal.aborted) {
      const minute = currentMinute();
      const key = `alerts:sent:${ruleId}:${minute}`;
      // Counted in Redis, because all workers share the limit.
      const [[, sent] = []] = (await redis.multi().incr(key).pexpire(key, 2 * MINUTE_MS).exec()) ?? [];
      if (Number(sent) > maxPerMinute) {
        limited.set(ruleId, minute);
        return;
      }
      const claimed = await claim(ruleId);
      if (!claimed) {
        await redis.decr(key);
        return;
      }
      await deliver(claimed);
    }
  }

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
    const { id, reason, issue, rule } = delivery;
    if (!rule.enabled) return recordFailure(claimed, TURNED_OFF, undefined);
    if (claimed.attempts > retryDelaysMs.length + 1) {
      return recordFailure(claimed, "Sending was interrupted too many times", undefined);
    }

    const body = alertBody({ deliveryId: id, reason, project: rule.project, issue });
    const error = await sendWebhook({ url: rule.url, secret: rule.secret, deliveryId: id, body });
    if (error !== null) return recordFailure(claimed, error, retryDelaysMs[claimed.attempts - 1]);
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

  const stopped = runUntilStopped();
  return {
    close: async () => {
      stop.abort();
      await stopped;
      await Promise.all(active.values());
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
