import request from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { redis } from "../src/lib/redis.js";
import { app, closeConnections, loggedInAgent, uniqueEmail } from "./helpers.js";

afterAll(closeConnections);
beforeEach(async () => {
  const keys = await redis.keys("rate:login-account:*");
  if (keys.length) await redis.del(keys);
});

const password = "correct-horse";

describe("authentication", () => {
  it("registers, stays logged in and logs out", async () => {
    const agent = request.agent(app);
    const email = uniqueEmail();
    const registered = await agent.post("/api/auth/register").send({ email: email.toUpperCase(), password, name: "Dana" });
    expect(registered.status).toBe(201);
    expect(registered.body).toEqual({ id: expect.any(String), email, name: "Dana" });
    expect(registered.headers["set-cookie"]![0]).toMatch(/HttpOnly.*SameSite=Lax/);

    expect((await agent.get("/api/auth/me")).body.email).toBe(email);
    expect((await agent.post("/api/auth/logout")).status).toBe(204);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("ends the session on the server at logout, so a copied cookie stops working", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: uniqueEmail(), password });
    const cookie = res.headers["set-cookie"]![0]!.split(";")[0]!;
    await request(app).post("/api/auth/logout").set("Cookie", cookie);
    expect((await request(app).get("/api/auth/me").set("Cookie", cookie)).status).toBe(401);
  });

  it("never stores the password itself", async () => {
    const email = uniqueEmail();
    await request(app).post("/api/auth/register").send({ email, password });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).not.toContain(password);
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const email = uniqueEmail();
    await request(app).post("/api/auth/register").send({ email, password });
    const wrong = await request(app).post("/api/auth/login").send({ email, password: "wrong" });
    const unknown = await request(app).post("/api/auth/login").send({ email: uniqueEmail(), password });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect((await request(app).post("/api/auth/login").send({ email, password })).status).toBe(200);
  });

  it("rejects a duplicate email, a short password and broken JSON", async () => {
    const email = uniqueEmail();
    await request(app).post("/api/auth/register").send({ email, password });
    expect((await request(app).post("/api/auth/register").send({ email, password })).status).toBe(409);
    expect((await request(app).post("/api/auth/register").send({ email: uniqueEmail(), password: "short" })).status).toBe(400);
    const broken = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{");
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe("invalid_json");
  });

  it("blocks repeated login attempts on one account", async () => {
    const email = uniqueEmail();
    const attempts = await Promise.all(
      Array.from({ length: 11 }, () => request(app).post("/api/auth/login").send({ email, password: "wrong" })),
    );
    expect(attempts.filter((res) => res.status === 429)).toHaveLength(1);
    expect(attempts.find((res) => res.status === 429)!.headers["retry-after"]).toMatch(/^\d+$/);
  });
});

describe("projects", () => {
  it("requires login", async () => {
    expect((await request(app).get("/api/projects")).status).toBe(401);
    const res = await request(app).post("/api/projects").send({ name: "x" });
    expect(res.status).toBe(401);
    expect(res.headers).toMatchObject({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
  });

  it("creates a project with its own API key", async () => {
    const agent = await loggedInAgent();
    const a = await agent.post("/api/projects").send({ name: "Shop" });
    const b = await agent.post("/api/projects").send({ name: "Blog" });
    expect(a.status).toBe(201);
    expect(a.body.apiKey).toMatch(/^dp_[\w-]{32}$/);
    expect(a.body.apiKey).not.toBe(b.body.apiKey);
    expect((await agent.get("/api/projects")).body.map((p: { name: string }) => p.name)).toEqual(["Blog", "Shop"]);
  });

  it("hides one user's projects from another", async () => {
    const [owner, stranger] = await Promise.all([loggedInAgent(), loggedInAgent()]);
    const { body: project } = await owner.post("/api/projects").send({ name: "Private" });
    expect((await owner.get(`/api/projects/${project.id}`)).status).toBe(200);
    expect((await stranger.get(`/api/projects/${project.id}`)).status).toBe(404);
    expect((await stranger.get("/api/projects")).body).toEqual([]);
    expect((await stranger.get("/api/projects/not-a-uuid")).status).toBe(404);
  });
});

describe("limits for new accounts and projects", () => {
  it("allows 20 projects, also when they are created at once", async () => {
    const agent = await loggedInAgent();
    const results = await Promise.all(Array.from({ length: 22 }, () => agent.post("/api/projects").send({ name: "Shop" })));
    expect(results.filter(({ status }) => status === 201)).toHaveLength(20);
    expect(results.filter(({ status }) => status === 403)).toHaveLength(2);
    await agent.delete(`/api/projects/${results.find(({ status }) => status === 201)!.body.id}`);
    expect((await agent.post("/api/projects").send({ name: "Shop" })).status).toBe(201);
  });

  it("can be closed for new accounts, while others still log in", async () => {
    const user = { email: uniqueEmail(), password: "correct-horse" };
    await request(app).post("/api/auth/register").send(user);
    const setting = vi.spyOn(env, "ALLOW_REGISTRATION", "get").mockReturnValue(false);
    const res = await request(app).post("/api/auth/register").send({ ...user, email: uniqueEmail() });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("registration_closed");
    expect((await request(app).post("/api/auth/login").send(user)).status).toBe(200);
    setting.mockRestore();
  });
});
