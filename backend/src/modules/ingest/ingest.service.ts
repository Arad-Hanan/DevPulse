import { randomUUIDv7 } from "node:crypto";
import { ingestEventSchema } from "@devpulse/shared";
import { HttpError } from "../../lib/http-error.js";
import type { EventJob } from "../../queue/event-queue.js";

export function parseEvent(body: unknown): Pick<EventJob, "id" | "event"> {
  try {
    const { id = randomUUIDv7(), ...event } = ingestEventSchema.parse(body);
    return { id, event: { ...event, timestamp: eventTime(event.timestamp) } };
  } catch (err) {
    // A payload with thousands of nested levels overflows the stack during validation.
    if (err instanceof RangeError) throw new HttpError(400, "invalid_request", "The payload is nested too deeply");
    throw err;
  }
}

/** The reported time, or now when it is missing, in the future, before 1970 or not a real date. */
function eventTime(reported: string | undefined): string {
  const now = Date.now();
  const time = Date.parse(reported ?? "");
  return new Date(time > 0 && time <= now ? time : now).toISOString();
}
