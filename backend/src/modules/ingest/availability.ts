import type { RequestHandler } from "express";
import { HttpError } from "../../lib/http-error.js";

const TIMEOUT_MS = 3_000;

function unavailable(cause: unknown): HttpError {
  const error = new HttpError(503, "unavailable", "Events cannot be accepted right now, try again later");
  error.cause = cause;
  return error;
}

/** Turns a Redis or PostgreSQL failure, or no answer in time, into a 503. */
export async function orUnavailable<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (err) {
    throw err instanceof HttpError ? err : unavailable(err);
  } finally {
    clearTimeout(timer);
  }
}

/** The same for a middleware. If it finishes after the timeout, the request does not continue. */
export function stepOrUnavailable(step: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    await orUnavailable(
      new Promise<void>((resolve, reject) => {
        const done = (err?: unknown) => (err ? reject(err) : resolve());
        Promise.resolve(step(req, res, done)).catch(reject);
      }),
    );
    next();
  };
}
