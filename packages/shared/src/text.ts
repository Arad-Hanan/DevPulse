import { z } from "zod";

/** PostgreSQL rejects NUL characters and unpaired surrogates, so neither may reach the database. */
export function cleanText(value: string): string {
  return value.replaceAll("\0", "").toWellFormed();
}

/** Long values are cut rather than rejected: a shortened error report beats a lost one. */
export const cutText = (maxLength: number) => z.string().transform((value) => cleanText(value.slice(0, maxLength)));

/** Deep nesting makes a small payload enormous once it is indented for display. */
const MAX_DEPTH = 20;

export function cleanJson(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[Truncated]";
  if (Array.isArray(value)) return value.map((item) => cleanJson(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanText(key), cleanJson(item, depth + 1)]));
}
