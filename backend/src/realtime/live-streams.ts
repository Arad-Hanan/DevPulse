import { liveMessageSchema } from "@devpulse/shared";
import type { Response } from "express";
import type { Redis } from "ioredis";
import { HttpError } from "../lib/http-error.js";
import { LIVE_CHANNEL } from "../lib/live.js";
import { logger } from "../lib/logger.js";
import { redis } from "../lib/redis.js";

const PROJECT_DELETED_CHANNEL = "project-deleted";
const HEARTBEAT_MS = 25_000;
// Reconnecting checks the session again, so a logged-out user does not keep an open stream.
const MAX_STREAM_MS = 10 * 60_000;

const streams = new Map<string, Set<Response>>();
let subscription: Promise<Redis> | undefined;

/** One Redis connection serves every open stream of this process. */
async function subscribe(): Promise<Redis> {
  const connection = redis.duplicate();
  connection.on("error", (err) => logger.error({ err }, "Live updates connection error"));
  connection.on("message", (channel, text) => {
    if (channel === PROJECT_DELETED_CHANNEL) endStreams(streams.get(text));
    else deliver(text);
  });
  // Messages may be missed while disconnected. Browsers reload their data when they reconnect.
  connection.on("close", endAllStreams);
  try {
    await connection.subscribe(LIVE_CHANNEL, PROJECT_DELETED_CHANNEL);
    return connection;
  } catch (err) {
    connection.disconnect();
    throw err;
  }
}

async function ensureSubscribed(): Promise<void> {
  subscription ??= subscribe().catch((err: unknown) => {
    subscription = undefined;
    throw err;
  });
  const connection = await subscription.catch(() => null);
  if (connection?.status !== "ready") throw new HttpError(503, "unavailable", "Live updates are not available right now");
}

function deliver(text: string): void {
  try {
    const { projectId } = liveMessageSchema.parse(JSON.parse(text));
    for (const res of streams.get(projectId) ?? []) res.write(`data: ${text}\n\n`);
  } catch (err) {
    logger.warn({ err }, "Ignored an invalid live message");
  }
}

/** Keeps the response open and sends it every change in the project. */
export async function openStream(projectId: string, res: Response): Promise<void> {
  await ensureSubscribed();
  if (res.closed) return;

  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  res.write(": connected\n\n");

  const projectStreams = streams.get(projectId) ?? new Set();
  streams.set(projectId, projectStreams.add(res));
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);
  const limit = setTimeout(() => res.end(), MAX_STREAM_MS);
  res.on("close", () => {
    clearInterval(heartbeat);
    clearTimeout(limit);
    projectStreams.delete(res);
    if (projectStreams.size === 0 && streams.get(projectId) === projectStreams) streams.delete(projectId);
  });
}

function endStreams(projectStreams: Iterable<Response> = []): void {
  for (const res of projectStreams) res.end();
}

function endAllStreams(): void {
  for (const projectStreams of streams.values()) endStreams(projectStreams);
}

/** Ends the streams of a deleted project in all server processes. If that fails, they end at their time limit. */
export async function endProjectStreams(projectId: string): Promise<void> {
  try {
    await redis.publish(PROJECT_DELETED_CHANNEL, projectId);
  } catch (err) {
    logger.warn({ err }, "Could not end the live streams of a deleted project");
  }
}

/** Without this, open streams would keep the server from shutting down. */
export async function closeLiveStreams(): Promise<void> {
  endAllStreams();
  const connection = await subscription?.catch(() => null);
  subscription = undefined;
  connection?.disconnect();
}
