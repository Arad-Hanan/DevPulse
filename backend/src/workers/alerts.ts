import type { RunningWorkers } from "./index.js";

/** Sends the alerts that wait in AlertDelivery. */
export function startAlerts(): RunningWorkers {
  return { close: async () => {} };
}
