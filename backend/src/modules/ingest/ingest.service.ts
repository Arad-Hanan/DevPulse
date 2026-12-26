import { createHash, randomUUIDv7 } from "node:crypto";
import { ingestEventSchema } from "@devpulse/shared";
import { env } from "../../config/env.js";
import { HttpError } from "../../lib/http-error.js";
import type { EventJob } from "../../queue/event-queue.js";

const DAY_MS = 24 * 60 * 60 * 1_000;

export function parseEvent(projectId: string, body: unknown): Pick<EventJob, "id" | "event"> {
  try {
    const { id: clientId, ...event } = ingestEventSchema.parse(body);
    const id = clientId ? eventId(projectId, clientId) : randomUUIDv7();
    return { id, event: { ...event, timestamp: eventTime(event.timestamp) } };
  } catch (err) {
    // A payload with thousands of nested levels overflows the stack during validation.
    if (err instanceof RangeError) throw new HttpError(400, "invalid_request", "The payload is nested too deeply");
    throw err;
  }
}

/** Always the same for one client id, and different in each project, so that projects cannot affect each other. */
function eventId(projectId: string, clientId: string): string {
  const hash = createHash("sha256").update(`${projectId}:${clientId.toLowerCase()}`).digest("hex");
  // Version 8 marks an id with its own way of being made.
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/**
 * The reported time, or now when it is missing, in the future or not a real date. Also when it is older than events are
 * kept: that is usually a wrong clock, and the event would be deleted within the hour.
 */
function eventTime(reported: string | undefined): string {
  const now = Date.now();
  const time = Date.parse(reported ?? "");
  return new Date(time > now - env.EVENT_RETENTION_DAYS * DAY_MS && time <= now ? time : now).toISOString();
}
