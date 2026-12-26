import type { Request, RequestHandler } from "express";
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
local count = redis.call("INCR", KEYS[1])
if count == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end
return {count, redis.call("TTL", KEYS[1])}
`;

/** Allows `limit` requests per key in each fixed window. Counts are shared by all server processes. */
export function rateLimit({ name, limit, windowSeconds, key }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const [count, ttl] = (await redis.eval(INCREMENT, 1, `rate:${name}:${key(req)}`, windowSeconds)) as [number, number];
    if (count > limit) {
      res.set("Retry-After", String(Math.max(ttl, 1)));
      throw new HttpError(429, "rate_limited", "Too many requests, try again later");
    }
    next();
  };
}
