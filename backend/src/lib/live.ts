import type { LiveMessage } from "@devpulse/shared";
import { redis } from "./redis.js";

export const LIVE_CHANNEL = "live";

/** Tells open dashboards that an issue changed. Call it only after the change is saved. */
export async function publishIssueChanged(projectId: string, issueId: string): Promise<void> {
  const message: LiveMessage = { type: "issue.changed", projectId, issueId };
  await redis.publish(LIVE_CHANNEL, JSON.stringify(message));
}
