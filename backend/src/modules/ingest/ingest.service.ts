import { randomUUIDv7 } from "node:crypto";
import { ingestEventSchema } from "@devpulse/shared";
import { HttpError } from "../../lib/http-error.js";
import { enqueueEvent, type EventJob } from "../../queue/event-queue.js";

export function parseEvent(body: unknown): EventJob["event"] {
  try {
    const event = ingestEventSchema.parse(body);
    return { ...event, timestamp: eventTime(event.timestamp) };
  } catch (err) {
    // A payload with thousands of nested levels overflows the stack during validation.
    if (err instanceof RangeError) throw new HttpError(400, "invalid_request", "The payload is nested too deeply");
    throw err;
  }
}

/** Returns the id the event will have once the worker saves it. */
export async function queueEvent(projectId: string, event: EventJob["event"]): Promise<string> {
  const id = randomUUIDv7();
  await enqueueEvent({ id, projectId, event });
  return id;
}

/** The reported time, or now when it is missing, in the future, before 1970 or not a real date. */
function eventTime(reported: string | undefined): string {
  const now = Date.now();
  const time = Date.parse(reported ?? "");
  return new Date(time > 0 && time <= now ? time : now).toISOString();
}
