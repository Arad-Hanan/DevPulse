import type { Request, RequestHandler, Response } from "express";
import { HttpError } from "../lib/http-error.js";
import { redis } from "../lib/redis.js";

interface RateLimitOptions {
  name: string;
  limit: number;
  windowSeconds: number;
  key: (req: Request) => string;
}

// Atomic, so a key can never be left without an expiry.
const INCREMENT = `
local count = redis.call("INCRBY", KEYS[1], ARGV[1])
if count == tonumber(ARGV[1]) then redis.call("EXPIRE", KEYS[1], ARGV[2]) end
return {count, redis.call("TTL", KEYS[1])}
`;

/** Nobody has to wait longer before asking again. The limit may have been raised meanwhile. */
const MAX_RETRY_SECONDS = 60 * 60;

/** Adds to what a key has used in the current fixed window, and fails above the limit. Shared by all server processes. */
export async function useUp(
  res: Response,
  { name, key, amount, limit, windowSeconds }: { name: string; key: string; amount: number; limit: number; windowSeconds: number },
): Promise<void> {
  const [count, ttl] = (await redis.eval(INCREMENT, 1, `rate:${name}:${key}`, amount, windowSeconds)) as [number, number];
  if (count <= limit) return;
  res.set("Retry-After", String(Math.min(Math.max(ttl, 1), MAX_RETRY_SECONDS)));
  throw new HttpError(429, "rate_limited", "Too many requests, try again later");
}

/** What a key has used in its current window, without adding to it. */
export async function getUsed(name: string, key: string): Promise<{ count: number; endsAt: Date }> {
  const redisKey = `rate:${name}:${key}`;
  const [count, ttl] = await Promise.all([redis.get(redisKey), redis.ttl(redisKey)]);
  return { count: Number(count), endsAt: new Date(Date.now() + Math.max(ttl, 0) * 1_000) };
}

/** Allows `limit` requests per key in each fixed window. */
export function rateLimit({ name, limit, windowSeconds, key }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    await useUp(res, { name, key: key(req), amount: 1, limit, windowSeconds });
    next();
  };
}
