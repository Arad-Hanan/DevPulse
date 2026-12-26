import { createHash, randomBytes } from "node:crypto";
import { redis } from "../../lib/redis.js";

export const SESSION_COOKIE = "devpulse_session";
export const SESSION_SECONDS = 7 * 24 * 60 * 60;

// Only a hash is stored, so reading Redis does not reveal usable session tokens.
const keyFor = (token: string) => `session:${createHash("sha256").update(token).digest("hex")}`;

export async function createSession(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await redis.set(keyFor(token), userId, "EX", SESSION_SECONDS);
  return token;
}

export const getSessionUserId = (token: string): Promise<string | null> => redis.get(keyFor(token));

export async function deleteSession(token: string): Promise<void> {
  await redis.del(keyFor(token));
}
