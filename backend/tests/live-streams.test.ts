import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { publishIssueChanged } from "../src/lib/live.js";
import { closeLiveStreams } from "../src/realtime/live-streams.js";
import { app, closeConnections, uniqueEmail } from "./helpers.js";

const server = app.listen(0);
let baseUrl: string;

beforeAll(() => {
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await closeLiveStreams();
  server.close();
  await closeConnections();
});

async function userWithProject() {
  const registered = await request(server).post("/api/auth/register").send({ email: uniqueEmail(), password: "correct-horse" });
  const cookie = registered.headers["set-cookie"]![0]!.split(";")[0]!;
  const project = await request(server).post("/api/projects").set("Cookie", cookie).send({ name: "Live" });
  return { cookie, projectId: project.body.id as string };
}

const open = (projectId: string, cookie = "") => fetch(`${baseUrl}/api/projects/${projectId}/stream`, { headers: { cookie } });

/** Reads until the text appears or the stream ends, and returns everything received. */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, text: string) {
  const decoder = new TextDecoder();
  let received = "";
  while (!received.includes(text)) {
    const { done, value } = await reader.read();
    if (done) break;
    received += decoder.decode(value, { stream: true });
  }
  return received;
}

it("delivers changes of this project only", async () => {
  const { cookie, projectId } = await userWithProject();
  const res = await open(projectId, cookie);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const reader = res.body!.getReader();
  await readUntil(reader, "connected");

  const [otherIssue, issueId] = [randomUUID(), randomUUID()];
  await publishIssueChanged(randomUUID(), otherIssue);
  await publishIssueChanged(projectId, issueId);
  const received = await readUntil(reader, issueId);
  expect(received).toContain(`data: ${JSON.stringify({ type: "issue.changed", projectId, issueId })}\n\n`);
  expect(received).not.toContain(otherIssue);
  await reader.cancel();
});

it("is closed to visitors and to other users", async () => {
  const [owner, stranger] = await Promise.all([userWithProject(), userWithProject()]);
  expect((await open(owner.projectId)).status).toBe(401);
  expect((await open(owner.projectId, stranger.cookie)).status).toBe(404);
});

it("ends open streams at shutdown and accepts new ones afterwards", async () => {
  const { cookie, projectId } = await userWithProject();
  const reader = (await open(projectId, cookie)).body!.getReader();
  await readUntil(reader, "connected");
  await closeLiveStreams();
  expect(await readUntil(reader, "never sent")).toBe("");

  const again = await open(projectId, cookie);
  expect(again.status).toBe(200);
  await again.body!.cancel();
});
