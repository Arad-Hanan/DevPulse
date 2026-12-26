// Checks a running DevPulse from the outside: node deploy/smoke-test.mjs <address> <state file>
// The first run creates data and writes the state file. Later runs check that this data is still there.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [address, stateFile] = process.argv.slice(2);
if (!address || !stateFile) throw new Error("Usage: node deploy/smoke-test.mjs <address> <state file>");

const RELEASE = "smoke-1";
let cookie = "";

async function call(method, path, { body, headers, status = 200 } = {}) {
  const res = await fetch(address + path, {
    method,
    headers: { cookie, ...(body !== undefined && { "content-type": "application/json" }), ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  assert.equal(res.status, status, `${method} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
  const newCookie = res.headers.get("set-cookie");
  if (newCookie) cookie = newCookie.split(";")[0];
  return { headers: res.headers, data: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
}

async function eventually(what, check) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await check().catch(() => undefined);
    if (result) return result;
    await sleep(500);
  }
  throw new Error(`Gave up waiting for ${what}`);
}

/** Resolves when the live stream of the project is open. `update` then resolves at its first message. */
async function openStream(projectId) {
  const res = await fetch(`${address}/api/projects/${projectId}/stream`, {
    headers: { cookie },
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(res.status, 200);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /connected/);
  const readUpdate = async () => {
    for (let text = ""; ; ) {
      const { done, value } = await reader.read();
      assert(!done, "The live stream ended without an update");
      text += value;
      const data = /^data: (.*)$/m.exec(text);
      if (data) {
        await reader.cancel();
        return JSON.parse(data[1]);
      }
    }
  };
  return { update: readUpdate() };
}

async function checkSavedData({ email, password, projectId, issueId, eventId }) {
  await call("POST", "/api/auth/login", { body: { email, password } });
  const { data: issue } = await call("GET", `/api/issues/${issueId}`);
  assert.deepEqual([issue.projectId, issue.count], [projectId, 1]);
  const { data: stack } = await call("GET", `/api/issues/${issueId}/events/${eventId}/stack`);
  assert.match(stack.stackTrace, /src\/checkout\.ts:3:5/);
}

async function createData() {
  const user = { email: `${randomUUID()}@example.com`, password: randomUUID() };
  const { headers } = await call("POST", "/api/auth/register", { body: user, status: 201 });
  assert.match(headers.get("set-cookie"), /; HttpOnly; Secure; SameSite=Lax/);
  const { data: project } = await call("POST", "/api/projects", { body: { name: "Smoke test" }, status: 201 });
  console.log("ok  register and create a project");

  const { data: upload } = await call("POST", `/api/projects/${project.id}/source-maps/token`, { status: 201 });
  // Says that line 1, column 1 of the built file is line 3, column 5 of the source.
  const map = { version: 3, sources: ["src/checkout.ts"], names: [], mappings: "AAEI" };
  await call("PUT", `/api/source-maps?${new URLSearchParams({ release: RELEASE, file: "assets/app.js" })}`, {
    body: map,
    headers: { authorization: `Bearer ${upload.token}` },
    status: 204,
  });
  console.log("ok  upload a source map");

  const { update } = await openStream(project.id);
  await call("POST", "/api/ingest/events", {
    body: {
      type: "TypeError",
      message: "smoke test",
      release: RELEASE,
      stackTrace: "TypeError: smoke test\n    at pay (https://shop.example.com/assets/app.js:1:1)",
    },
    headers: { "x-api-key": project.apiKey },
    status: 202,
  });
  const { issueId } = await update;
  console.log("ok  send an event and receive a live update");

  const { data: issues } = await call("GET", `/api/projects/${project.id}/issues`);
  assert.deepEqual(issues.items.map(({ id }) => id), [issueId]);
  const { data: events } = await call("GET", `/api/issues/${issueId}/events`);
  return { ...user, projectId: project.id, issueId, eventId: events.items[0].id };
}

await eventually("the server", async () => (await fetch(`${address}/health`)).ok);
const page = await call("GET", "/projects/some-page");
assert.match(page.data, /<div id="root">/);
const script = /src="(\/assets\/[^"]+)"/.exec(page.data)[1];
assert.match((await call("GET", script)).headers.get("cache-control"), /immutable/);
await call("GET", "/assets/missing.js", { status: 404 });
console.log("ok  dashboard");

const isFirstRun = !existsSync(stateFile);
const state = isFirstRun ? await createData() : JSON.parse(readFileSync(stateFile, "utf8"));
await checkSavedData(state);
if (isFirstRun) writeFileSync(stateFile, JSON.stringify(state));
console.log("ok  issue and translated stack trace");
