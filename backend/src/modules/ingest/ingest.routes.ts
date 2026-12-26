import type { IngestResponse } from "@devpulse/shared";
import express, { Router, type RequestHandler } from "express";
import { env } from "../../config/env.js";
import { HttpError } from "../../lib/http-error.js";
import { currentProject, requireApiKey } from "../../middleware/api-key.js";
import { rateLimit, useUp } from "../../middleware/rate-limit.js";
import { enqueueEvent } from "../../queue/event-queue.js";
import { orUnavailable, stepOrUnavailable } from "./availability.js";
import { parseEvent } from "./ingest.service.js";

/** Any website may report errors. No cookies are involved, so credentials stay off. */
const allowAnyOrigin: RequestHandler = (req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Expose-Headers", "Retry-After");
  if (req.method !== "OPTIONS") {
    next();
    return;
  }
  res.set("Access-Control-Allow-Methods", "POST");
  res.set("Access-Control-Allow-Headers", "content-type, x-api-key");
  res.set("Access-Control-Max-Age", "86400");
  res.status(204).end();
};

/** Browsers always send Origin with a POST, and pages cannot change it. Other clients, such as Node.js, send none. */
const requireAllowedOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get("origin");
  const { allowedOrigins } = currentProject(req);
  if (origin !== undefined && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
    throw new HttpError(403, "origin_not_allowed", "This website is not in the project's list of allowed websites");
  }
  next();
};

export const INGEST_LIMIT_PER_MINUTE = 1_000;

const perIp = rateLimit({
  name: "ingest-ip",
  limit: INGEST_LIMIT_PER_MINUTE,
  windowSeconds: 60,
  key: (req) => req.ip ?? "unknown",
});
const perProject = rateLimit({
  name: "ingest-project",
  limit: INGEST_LIMIT_PER_MINUTE,
  windowSeconds: 60,
  key: (req) => currentProject(req).id,
});

/** Added to the size of each event, for what the database needs besides its content. */
const ROW_BYTES = 1_000;

/** Mounted at /api/ingest, before the dashboard's body parser and login. */
export const ingestRoutes = Router();

ingestRoutes.use(allowAnyOrigin);

ingestRoutes.post(
  "/events",
  stepOrUnavailable(perIp),
  stepOrUnavailable(requireApiKey),
  // Before the project's limit, so that other websites cannot use it up.
  requireAllowedOrigin,
  stepOrUnavailable(perProject),
  express.json({ limit: "256kb" }),
  async (req, res) => {
    const { id: projectId, ownerId } = currentProject(req);
    const { id, event } = parseEvent(projectId, req.body);
    // API keys are public. Without this limit, a stranger who copies one could fill the disk within hours.
    await orUnavailable(
      useUp(res, {
        name: "ingest-bytes",
        key: ownerId,
        amount: Buffer.byteLength(JSON.stringify(event)) + ROW_BYTES,
        limit: env.INGEST_DAILY_MB * 1_000_000,
        windowSeconds: 24 * 60 * 60,
      }),
    );
    await orUnavailable(enqueueEvent({ id, projectId, event }));
    res.status(202).json({ id } satisfies IngestResponse);
  },
);
