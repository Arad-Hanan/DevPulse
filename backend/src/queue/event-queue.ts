import type { IngestEvent } from "@devpulse/shared";
import { Queue } from "bullmq";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";

export const EVENT_QUEUE = "events";

/** The event as it waits in Redis. `id` is also the job id and the primary key of the saved event. */
export interface EventJob {
  id: string;
  projectId: string;
  event: Omit<IngestEvent, "id" | "timestamp"> & { timestamp: string };
}

/** 1s, 2s, 4s... up to a minute, so saving resumes soon after the database is back. */
export const retryDelay = (attemptsMade: number): number => Math.min(1_000 * 2 ** (attemptsMade - 1), 60_000);

let queue: Queue<EventJob> | undefined;

export function getEventQueue(): Queue<EventJob> {
  if (queue) return queue;
  const created = new Queue<EventJob>(EVENT_QUEUE, {
    connection: redis,
    defaultJobOptions: {
      // Enough for about two days with the delays below, so a long database outage loses nothing.
      attempts: 3_000,
      backoff: { type: "custom" },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 10_000 },
    },
  });
  created.on("error", (err) => logger.error({ err }, "Event queue error"));
  // A queue whose first connection failed never recovers, so the next caller must get a new one.
  created.waitUntilReady().catch(() => {
    if (queue === created) queue = undefined;
  });
  queue = created;
  return created;
}

/** Resolves once Redis has stored the job. */
export async function enqueueEvent(job: EventJob): Promise<void> {
  await getEventQueue().add("event", job, { jobId: job.id });
}
