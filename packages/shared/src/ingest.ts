import { z } from "zod";
import { cleanJson, cleanText } from "./text.js";

/** Long values are cut rather than rejected: a shortened error report beats a lost one. */
const text = (maxLength: number) => z.string().transform((value) => cleanText(value.slice(0, maxLength)));

const label = (maxLength: number) =>
  text(maxLength)
    .transform((value) => value.trim() || undefined)
    .optional();

export const ingestEventSchema = z.object({
  /** Chosen by the client and repeated when it sends the event again, so that the event is counted once. */
  id: z.uuid().optional(),
  type: text(200).default("Error"),
  message: text(2_000),
  stackTrace: text(50_000).optional(),
  browser: text(500).optional(),
  url: text(2_000).optional(),
  /** Where the app runs, such as "production". */
  environment: label(100),
  /** The version of the app. */
  release: label(200),
  /** When the error happened. The server uses the time of arrival when it is missing. */
  timestamp: z.iso.datetime({ offset: true }).optional(),
  payload: z
    .record(z.string(), z.json())
    .transform((value) => cleanJson(value) as typeof value)
    .optional(),
});

/** What a client sends. */
export type IngestEventInput = z.input<typeof ingestEventSchema>;
/** What the server works with after validation. */
export type IngestEvent = z.output<typeof ingestEventSchema>;

export const ingestResponseSchema = z.object({ id: z.uuid() });
export type IngestResponse = z.infer<typeof ingestResponseSchema>;
