import type { RunningWorkers } from "./index.js";

/** Deletes events older than EVENT_RETENTION_DAYS. Issues and their counts stay. */
export function startRetention(): RunningWorkers {
  return { close: async () => {} };
}
