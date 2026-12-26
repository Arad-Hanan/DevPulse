import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../config/env.js";
import { publishIssueChanged } from "../lib/live.js";
import { logger } from "../lib/logger.js";
import { MAX_CONNECTIONS } from "../lib/prisma.js";
import { EVENT_QUEUE, retryDelay, type EventJob } from "../queue/event-queue.js";
import { startAlerts } from "./alerts.js";
import { startRetention } from "./retention.js";
import { saveEvent } from "./save-event.js";

export interface RunningWorkers {
  /** Finishes the jobs in progress, then stops. */
  close(): Promise<void>;
}

async function processEvent(job: EventJob): Promise<void> {
  const result = await saveEvent(job);
  if (result.status === "project-deleted") {
    logger.info({ eventId: job.id, projectId: job.projectId }, "Dropped an event of a deleted project");
  }
  if (result.status !== "saved") return;
  try {
    await publishIssueChanged(job.projectId, result.issueId);
  } catch (err) {
    logger.warn({ err }, "Could not announce the changed issue");
  }
}

export function startWorkers(): RunningWorkers {
  // Workers wait on Redis for a long time and must survive an outage, so commands may not give up.
  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const worker = new Worker<EventJob>(EVENT_QUEUE, (job) => processEvent(job.data), {
    connection,
    // Saving mostly waits for the disk. Each job needs a connection.
    concurrency: MAX_CONNECTIONS,
    // The default of 1 would give an event up when its worker dies twice. Saving an event again is safe.
    maxStalledCount: 100,
    settings: { backoffStrategy: retryDelay },
  });
  worker.on("error", (err) => logger.error({ err }, "Event worker error"));
  worker.on("failed", (job, err) =>
    logger.error({ err, eventId: job?.id, attempt: job?.attemptsMade }, "Could not save an event"),
  );

  const retention = startRetention();
  const alerts = startAlerts();

  return {
    close: async () => {
      // Waiting for a Redis that is gone would only delay the end. Its jobs run again, which is safe.
      if (connection.status !== "ready") connection.disconnect();
      await Promise.all([worker.close(), retention.close(), alerts.close()]);
      connection.disconnect();
    },
  };
}
