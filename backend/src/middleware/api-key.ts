import type { Request, RequestHandler } from "express";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { redis } from "../lib/redis.js";

declare global {
  namespace Express {
    interface Request {
      projectId?: string;
    }
  }
}

const CACHE_SECONDS = 60;
const cacheKey = (apiKey: string) => `api-key:${apiKey}`;

const invalidApiKey = () => new HttpError(401, "invalid_api_key", "The x-api-key header is missing or unknown");

async function findProjectId(apiKey: string): Promise<string | null> {
  const cached = await redis.get(cacheKey(apiKey));
  if (cached) return cached;
  const project = await prisma.project.findUnique({ where: { apiKey }, select: { id: true } });
  if (!project) return null;
  await redis.set(cacheKey(apiKey), project.id, "EX", CACHE_SECONDS);
  return project.id;
}

/** Call it after a key is revoked. Without it the key keeps working for up to a minute. */
export async function invalidateApiKey(apiKey: string): Promise<void> {
  await redis.del(cacheKey(apiKey));
}

export const requireApiKey: RequestHandler = async (req, _res, next) => {
  const apiKey = req.get("x-api-key");
  const projectId = apiKey ? await findProjectId(apiKey) : null;
  if (!projectId) throw invalidApiKey();
  req.projectId = projectId;
  next();
};

/** The project that owns the API key. Only for routes behind `requireApiKey`. */
export function currentProjectId(req: Request): string {
  if (!req.projectId) throw invalidApiKey();
  return req.projectId;
}
