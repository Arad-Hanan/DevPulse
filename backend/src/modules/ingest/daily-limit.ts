import type { IngestEvent, Usage } from "@devpulse/shared";
import type { Response } from "express";
import { env } from "../../config/env.js";
import { getUsed, useUp } from "../../middleware/rate-limit.js";

const NAME = "ingest-bytes";
const WINDOW_SECONDS = 24 * 60 * 60;
/** Added to the size of each event, for what the database needs besides its content. */
const ROW_BYTES = 1_000;

const maxBytes = () => env.INGEST_DAILY_MB * 1_000_000;

/** API keys are public. Without this limit, a stranger who copies one could fill the disk within hours. */
export function useUpDailyLimit(res: Response, ownerId: string, event: Omit<IngestEvent, "id">): Promise<void> {
  const amount = Buffer.byteLength(JSON.stringify(event)) + ROW_BYTES;
  return useUp(res, { name: NAME, key: ownerId, amount, limit: maxBytes(), windowSeconds: WINDOW_SECONDS });
}

export async function getUsage(ownerId: string): Promise<Usage> {
  const { count, endsAt } = await getUsed(NAME, ownerId);
  // Refused events are counted too, so more than the limit means that at least one was refused.
  return { maxBytes: maxBytes(), refusedUntil: count > maxBytes() ? endsAt.toISOString() : null };
}
