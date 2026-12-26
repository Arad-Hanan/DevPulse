import { z } from "zod";
import { HttpError } from "../../lib/http-error.js";

/** The sort key of the last row on a page. The next page starts right after it. */
export interface Position {
  time: Date;
  id: string;
}

const cursorSchema = z.tuple([
  // PostgreSQL has no year 0.
  z.iso.datetime({ precision: 3 }).refine((time) => !time.startsWith("0000")),
  z.uuid(),
]);

const encodeCursor = ({ time, id }: Position) =>
  Buffer.from(JSON.stringify([time.toISOString(), id])).toString("base64url");

export function decodeCursor(cursor: string): Position {
  try {
    const [time, id] = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    return { time: new Date(time), id };
  } catch {
    throw new HttpError(400, "invalid_cursor", "Invalid cursor");
  }
}

/** Expects one row more than `limit`, which shows whether there is another page. */
export function toPage<Row>(rows: Row[], limit: number, positionOf: (row: Row) => Position) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: last && rows.length > limit ? encodeCursor(positionOf(last)) : null };
}
