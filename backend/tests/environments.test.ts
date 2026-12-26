import { randomUUID } from "node:crypto";
import { environmentsSchema, issuePageSchema } from "@devpulse/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof loggedInAgent>>;

let owner: Agent;
let stranger: Agent;

beforeAll(async () => {
  [owner, stranger] = await Promise.all([loggedInAgent(), loggedInAgent()]);
});
afterAll(closeConnections);

const createProject = async (): Promise<string> =>
  (await owner.post("/api/projects").send({ name: "Shop" })).body.id;

async function createIssue(projectId: string, data: Partial<Prisma.IssueUncheckedCreateInput>): Promise<string> {
  const time = new Date("2026-01-01T00:00:00.000Z");
  const issue = await prisma.issue.create({
    data: { projectId, fingerprint: randomUUID(), title: "TypeError", firstSeen: time, lastSeen: time, ...data },
  });
  return issue.id;
}

describe("GET /api/projects/:projectId/issues?environment", () => {
  async function list(projectId: string, query: Record<string, string | number>) {
    const res = await owner.get(`/api/projects/${projectId}/issues`).query(query);
    expect(res.status).toBe(200);
    const page = issuePageSchema.parse(res.body);
    return { ids: page.items.map((issue) => issue.id), nextCursor: page.nextCursor };
  }

  it("finds issues that were ever seen in the environment, by its exact name", async () => {
    const projectId = await createProject();
    const both = await createIssue(projectId, { environments: ["staging", "production"] });
    const staging = await createIssue(projectId, { environments: ["staging"] });
    const none = await createIssue(projectId, {});
    await createIssue(await createProject(), { environments: ["production"] });

    expect((await list(projectId, { environment: "production" })).ids).toEqual([both]);
    expect((await list(projectId, { environment: "staging" })).ids.sort()).toEqual([both, staging].sort());
    for (const environment of ["Production", "prod", "%", "{production}", "production,staging", "it's"]) {
      expect((await list(projectId, { environment })).ids).toEqual([]);
    }
    expect((await list(projectId, { environment: "" })).ids.sort()).toEqual([both, staging, none].sort());
  });

  it("works together with status, search and the cursor", async () => {
    const projectId = await createProject();
    const matching = { status: "RESOLVED", title: "Cart failed" } as const;
    const expected: string[] = [];
    for (let i = 0; i < 5; i++) {
      const lastSeen = new Date(Date.UTC(2026, 0, 1, 0, i));
      expected.unshift(await createIssue(projectId, { ...matching, environments: ["production"], lastSeen }));
      await createIssue(projectId, { ...matching, environments: ["staging"], lastSeen });
      await createIssue(projectId, { ...matching, environments: ["production"], status: "IGNORED", lastSeen });
      await createIssue(projectId, { ...matching, environments: ["production"], title: "Login failed", lastSeen });
    }

    const query = { environment: "production", status: "RESOLVED", search: "cart", limit: 2 };
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const page = await list(projectId, { ...query, ...(cursor && { cursor }) });
      pages.push(page.ids);
      cursor = page.nextCursor;
    } while (cursor && pages.length < 10);
    expect(pages).toEqual([expected.slice(0, 2), expected.slice(2, 4), expected.slice(4)]);
  });
});

describe("GET /api/projects/:projectId/environments", () => {
  it("lists each environment of the project once, in alphabetical order", async () => {
    const projectId = await createProject();
    await createIssue(projectId, { environments: ["staging", "production"] });
    await createIssue(projectId, { environments: ["production", "Beta"], status: "IGNORED" });
    await createIssue(projectId, { environments: ["alpha"] });
    await createIssue(await createProject(), { environments: ["other"] });

    const res = await owner.get(`/api/projects/${projectId}/environments`);
    expect(res.status).toBe(200);
    expect(environmentsSchema.parse(res.body)).toEqual(["alpha", "Beta", "production", "staging"]);
  });

  it("returns an empty list when no issue has an environment", async () => {
    const projectId = await createProject();
    await createIssue(projectId, {});
    expect((await owner.get(`/api/projects/${projectId}/environments`)).body).toEqual([]);
  });

  it("returns 404 for another user's, missing or malformed project, and 401 without login", async () => {
    const projectId = await createProject();
    expect((await stranger.get(`/api/projects/${projectId}/environments`)).status).toBe(404);
    expect((await owner.get(`/api/projects/${randomUUID()}/environments`)).status).toBe(404);
    expect((await owner.get("/api/projects/not-a-uuid/environments")).status).toBe(404);
    expect((await request(app).get(`/api/projects/${projectId}/environments`)).status).toBe(401);
  });
});
