import type { ApiError } from "@devpulse/shared";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError, z } from "zod";
import { HttpError, notFound } from "../lib/http-error.js";
import { logger } from "../lib/logger.js";

export const notFoundHandler: RequestHandler = () => {
  throw notFound("Route");
};

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const { status, code, message } = toHttpError(err);
  if (status >= 500) (req.log ?? logger).error({ err }, "Request failed");
  res.status(status).json({ error: { code, message } } satisfies ApiError);
};

function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof ZodError) return new HttpError(400, "invalid_request", z.prettifyError(err));
  // Errors raised by Express while it reads the body.
  if (err instanceof Error && "type" in err) {
    if (err.type === "entity.too.large") return new HttpError(413, "too_large", "Request body is too large");
    if (err.type === "entity.parse.failed") return new HttpError(400, "invalid_json", "Request body is not valid JSON");
  }
  return new HttpError(500, "internal_error", "Something went wrong");
}
