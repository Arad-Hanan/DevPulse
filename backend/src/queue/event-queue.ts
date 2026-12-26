import type { IngestEvent } from "@devpulse/shared";

export const EVENT_QUEUE = "events";

/** The event as it waits in Redis. `id` is also the job id and the primary key of the saved event. */
export interface EventJob {
  id: string;
  projectId: string;
  event: Omit<IngestEvent, "timestamp"> & { timestamp: string };
}
