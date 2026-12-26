import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";

export const app = createApp({ healthChecks: {} });

export const uniqueEmail = () => `${randomUUID()}@example.com`;

/** Registers a new user and returns a client that stays logged in. */
export async function loggedInAgent() {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/register").send({ email: uniqueEmail(), password: "correct-horse" });
  if (res.status !== 201) throw new Error(`Registration failed: ${res.status} ${res.text}`);
  return agent;
}

export async function closeConnections() {
  await prisma.$disconnect();
  redis.disconnect();
}
