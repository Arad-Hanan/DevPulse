import { randomUUID } from "node:crypto";
import type { Request, RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

/** What the ingest API needs to know about a project. */
interface KeyProject {
  id: string;
  ownerId: string;
  allowedOrigins: string[];
}

declare global {
  namespace Express {
    interface Request {
      project?: KeyProject;
    }
  }
}

const CACHE_SECONDS = 60;
const TICKET_SECONDS = 10;
const CHANGED = "changed";
const cacheKey = (apiKey: string) => `key-owner:${apiKey}`;

const REPLACE_TICKET = `
if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3]) end`;

const invalidApiKey = () => new HttpError(401, "invalid_api_key", "The x-api-key header is missing or unknown");

/**
 * Before reading the database, a request leaves a ticket in the empty cache entry, and it stores what it read only if
 * the ticket is still there. A change of the project overwrites the ticket, so an old row that arrives late is not stored.
 */
async function findProject(apiKey: string): Promise<KeyProject | null> {
  const key = cacheKey(apiKey);
  const cached = await redis.get(key);
  if (cached?.startsWith("{")) return JSON.parse(cached) as KeyProject;

  const ticket = randomUUID();
  const mayStore = !cached && (await redis.set(key, ticket, "EX", TICKET_SECONDS, "NX"));
  const project = await prisma.project.findUnique({ where: { apiKey }, select: { id: true, ownerId: true, allowedOrigins: true } });
  if (project && mayStore) await redis.eval(REPLACE_TICKET, 1, key, ticket, JSON.stringify(project), CACHE_SECONDS);
  return project;
}

/**
 * Makes requests with this key read the database for the next minute. Call it just before committing a change of the
 * project, and give the change up if it fails. Nothing is then left to do after the commit that could fail.
 */
export async function invalidateApiKey(apiKey: string): Promise<void> {
  try {
    await redis.set(cacheKey(apiKey), CHANGED, "EX", CACHE_SECONDS);
  } catch (err) {
    const error = new HttpError(503, "unavailable", "The change could not be made right now. Try again later.");
    error.cause = err;
    throw error;
  }
}

export const requireApiKey: RequestHandler = async (req, _res, next) => {
  const apiKey = req.get("x-api-key");
  const project = apiKey ? await findProject(apiKey) : null;
  if (!project) throw invalidApiKey();
  req.project = project;
  next();
};

/** The project that owns the API key. Only for routes behind `requireApiKey`. */
export function currentProject(req: Request): KeyProject {
  if (!req.project) throw invalidApiKey();
  return req.project;
}
