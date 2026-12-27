import { environmentsSchema, eventPageSchema, eventStackSchema, eventStatsSchema, issuePageSchema, issueSchema, projectSchema } from "@devpulse/shared";
import { expect, it, vi } from "vitest";
import { createDemoServer } from "../demo/server.js";

const setUp = () => {
  const server = createDemoServer();
  const call = async (method: string, path: string, body?: unknown) =>
    (await server.respond(method, new URL(`https://demo.test/api${path}`), body)).json();
  return { server, call, projectId: server.projectIds()[0]! };
};

it("answers with data that fits the schemas of the real API", async () => {
  const { server, call } = setUp();
  for (const projectId of server.projectIds()) {
    projectSchema.parse(await call("GET", `/projects/${projectId}`));
    environmentsSchema.parse(await call("GET", `/projects/${projectId}/environments`));
    const { items: issues } = issuePageSchema.parse(await call("GET", `/projects/${projectId}/issues`));
    for (const issue of issues) {
      const { items: events, nextCursor } = eventPageSchema.parse(await call("GET", `/issues/${issue.id}/events`));
      eventStackSchema.parse(await call("GET", `/issues/${issue.id}/events/${events[0]!.id}/stack`));
      expect(nextCursor !== null).toBe(issue.count > events.length);
    }
    const stats = eventStatsSchema.parse(await call("GET", `/projects/${projectId}/stats?period=30d`));
    const counted = stats.buckets.reduce((sum, { count }) => sum + count, 0);
    expect(stats.buckets).toHaveLength(30);
    expect(counted).toBe(issues.reduce((sum, { count }) => sum + count, 0));
  }
});

it("adds a new issue, tells the open page, and reopens a resolved issue at last", async () => {
  const { server, call, projectId } = setUp();
  const listener = vi.fn();
  server.listen(projectId, listener);
  const list = async () => issuePageSchema.parse(await call("GET", `/projects/${projectId}/issues`)).items;
  const before = await list();

  server.newError(projectId);
  const [newest, ...others] = await list();
  expect(others).toHaveLength(before.length);
  expect(newest).toMatchObject({ count: 1, status: "UNRESOLVED" });
  expect(listener).toHaveBeenCalledWith({ type: "issue.changed", projectId, issueId: newest!.id });

  for (let i = 0; i < 5; i++) server.newError(projectId);
  const resolved = (issues: typeof before) => issues.filter(({ status }) => status === "RESOLVED").length;
  expect(resolved(await list())).toBeLessThan(resolved(before));
});

it("changes the status of an issue and refuses what does not exist", async () => {
  const { server, call, projectId } = setUp();
  const [issue] = issuePageSchema.parse(await call("GET", `/projects/${projectId}/issues?status=UNRESOLVED`)).items;
  expect(issueSchema.parse(await call("PATCH", `/issues/${issue!.id}`, { status: "IGNORED" })).status).toBe("IGNORED");
  expect(server.respond("GET", new URL("https://demo.test/api/issues/nope"), undefined).status).toBe(404);
});
