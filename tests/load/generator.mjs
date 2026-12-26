// Runs inside the generator container. Reads one job as JSON from its input and prints the result as JSON.
import { randomInt, randomUUID } from "node:crypto";
import http from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

const HOST = "web";
const PORT = 8080;
const TIMEOUT_MS = 15_000;
const agent = new http.Agent({ keepAlive: true });
/** Separate, so that probes never wait for a free connection of the load. */
const loadAgent = new http.Agent({ keepAlive: true, maxSockets: 1_000 });

let nextAddress = 0;
/** Another visitor each time, from a range that is reserved for such tests (RFC 2544). */
function visitor() {
  nextAddress = (nextAddress + 1) % 5_000;
  return `198.18.${nextAddress >> 8}.${nextAddress & 255}`;
}

/** Resolves with the status, the text and the time it took. Status 0 is a failed connection or no answer in time. */
function call(method, path, { headers, body, from = agent } = {}) {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const end = (status, answer, cookie) => resolve({ status, text: answer, cookie, ms: performance.now() - startedAt });
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        method,
        path,
        agent: from,
        headers: {
          "x-forwarded-for": visitor(),
          ...(body !== undefined && { "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
          ...headers,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => end(res.statusCode, Buffer.concat(chunks).toString(), res.headers["set-cookie"]?.[0].split(";")[0]));
        res.on("error", () => end(0, ""));
      },
    );
    req.on("error", () => end(0, ""));
    req.end(body);
  });
}

function summary(values) {
  if (values.length === 0) return null;
  const sorted = Float64Array.from(values).sort();
  const at = (share) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] * 10) / 10;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

/** Letters only, because the fingerprint ignores numbers. */
function word(number) {
  let letters = "";
  for (let rest = number; letters.length < 4 || rest > 0; rest = Math.floor(rest / 20)) letters += "ghijklmnopqrstuvwxyz"[rest % 20];
  return letters;
}

const stack = Array.from({ length: 12 }, (_, i) => `    at step${word(i)} (https://shop.example.com/assets/checkout/${word(i * 7)}.js:${i + 1}:${i * 31 + 7})`).join("\n");

/** About 1.4 KB, like an error in a small shop. */
const eventBody = (name, release) =>
  JSON.stringify({
    type: "TypeError",
    message: `Cannot read properties of undefined (reading '${name}')`,
    stackTrace: `TypeError: Cannot read properties of undefined\n${stack}`,
    browser: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    url: "https://shop.example.com/checkout/payment",
    environment: "production",
    release,
    payload: { cart: { items: 3, total: 120.5 }, user: { plan: "free" }, feature: "payment" },
  });

const send = (apiKey, body, from) => call("POST", "/api/ingest/events", { headers: { "x-api-key": apiKey }, body, from });

/** Creates accounts with projects through the API. */
async function createAccounts({ accounts, projects }) {
  const created = [];
  for (let i = 0; i < accounts; i++) {
    const user = { email: `${randomUUID()}@example.com`, password: randomUUID() };
    const { status, cookie } = await call("POST", "/api/auth/register", { body: JSON.stringify(user) });
    if (status !== 201) throw new Error(`Registering answered ${status}`);
    const own = [];
    for (let j = 0; j < projects; j++) {
      const res = await call("POST", "/api/projects", { headers: { cookie }, body: JSON.stringify({ name: `Load ${i}-${j}` }) });
      if (res.status !== 201) throw new Error(`Creating a project answered ${res.status}`);
      const { id, apiKey } = JSON.parse(res.text);
      own.push({ id, apiKey });
    }
    created.push({ cookie, projects: own });
  }
  return created;
}

/**
 * Sends events at a fixed rate, whether or not the server keeps up. The latency counts from the moment at which a
 * request was due, so a server that falls behind cannot hide it.
 */
async function sendLoad({ apiKeys, rate, issues, burst = 0 }, seconds, release, ids) {
  const latencies = [];
  const statuses = {};
  const pending = new Set();
  const startedAt = performance.now();
  const total = burst || Math.round(rate * seconds);
  let sent = 0;
  while (sent < total) {
    const due = burst || Math.min(total, 1 + Math.floor(((performance.now() - startedAt) / 1_000) * rate));
    for (; sent < due; sent++) {
      const dueAt = startedAt + (burst ? 0 : (sent / rate) * 1_000);
      const work = send(apiKeys[sent % apiKeys.length], eventBody(word(randomInt(issues)), release), loadAgent).then((res) => {
        latencies.push(performance.now() - dueAt);
        statuses[res.status] = (statuses[res.status] ?? 0) + 1;
        if (res.status === 202) ids.push(JSON.parse(res.text).id);
        pending.delete(work);
      });
      pending.add(work);
    }
    await sleep(2);
  }
  await Promise.all(pending);
  const duration = (performance.now() - startedAt) / 1_000;
  const accepted = statuses[202] ?? 0;
  return { offered: rate ?? null, sent, accepted, acceptedPerSecond: Math.round(accepted / duration), statuses, latency: summary(latencies) };
}

/** Opens a live stream and calls `onMessage` for each change. Resolves when the server has confirmed it. */
function openStream({ projectId, cookie }, onMessage, onEnd = () => {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: HOST, port: PORT, path: `/api/projects/${projectId}/stream`, headers: { cookie, "x-forwarded-for": visitor() }, agent: false },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`The stream answered ${res.statusCode}`));
          return;
        }
        let rest = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          const parts = (rest + chunk).split("\n\n");
          rest = parts.pop();
          for (const part of parts) {
            if (part === ": connected") resolve(() => req.destroy());
            else if (part.startsWith("data: ")) onMessage(JSON.parse(part.slice(6)).issueId);
          }
        });
        res.on("close", onEnd);
      },
    );
    req.on("error", (err) => {
      onEnd();
      reject(err);
    });
    req.end();
  });
}

/**
 * Sends one event after the other to a project that nobody else uses. Each makes a new issue, and the live update that
 * follows shows that it is saved and visible. `count` streams listen, and each one counts.
 */
async function probe(target, { until, intervalMs, release, ids }) {
  const { count = 1 } = target;
  const accepted = [];
  const visible = [];
  const allStreams = [];
  let ended = 0;
  let closing = false;
  let sentAt = 0;
  let arrived = () => {};
  const closers = [];
  for (let i = 0; i < count; i++) {
    closers.push(
      await openStream(target, () => {
        const ms = performance.now() - sentAt;
        allStreams.push(ms);
        arrived(ms);
      }, () => {
        if (!closing) ended++;
      }),
    );
  }
  target.ready();
  await target.start;
  await sleep(randomInt(intervalMs));
  while (performance.now() < until()) {
    const update = new Promise((resolve) => (arrived = resolve));
    sentAt = performance.now();
    const startedAt = sentAt;
    const res = await send(target.apiKey, eventBody(randomUUID().replace(/[^a-f]/g, "") + word(randomInt(1e12)), release));
    if (res.status === 202) {
      accepted.push(res.ms);
      ids.push(JSON.parse(res.text).id);
      visible.push(await Promise.race([update, sleep(180_000, 180_000, { ref: false })]));
    }
    await sleep(Math.max(0, intervalMs - (performance.now() - startedAt)));
  }
  await sleep(300);
  closing = true;
  for (const close of closers) close();
  return { accepted, visible, allStreams, ended };
}

/** Does what an open project page does: reloads the list at most once a second and the chart at most every 5 seconds. */
async function viewer(target, until, results) {
  let changed = false;
  const close = await openStream(target, () => (changed = true));
  target.ready();
  await target.start;
  const get = async (name, path) => {
    const res = await call("GET", path, { headers: { cookie: target.cookie } });
    (results[name] ??= []).push(res.ms);
    if (res.status !== 200) results.failed = (results.failed ?? 0) + 1;
  };
  const issues = () => get("issues", `/api/projects/${target.projectId}/issues`);
  const stats = () => get("stats", `/api/projects/${target.projectId}/stats?period=24h&timeZone=Europe%2FParis`);
  await sleep(randomInt(1_000));
  await Promise.all([issues(), stats()]);
  let statsAt = performance.now();
  while (performance.now() < until()) {
    if (!changed) {
      await sleep(20);
      continue;
    }
    changed = false;
    const work = [issues(), sleep(1_000)];
    if (performance.now() - statsAt > 5_000) work.push(stats().then(() => (statsAt = performance.now())));
    await Promise.all(work);
  }
  close();
}

/** Load, probes and viewers at the same time. */
async function runLoad({ seconds, load = [], probes = [], viewers = [], probeIntervalMs = 250, release }) {
  const ids = [];
  let endsAt = Infinity;
  const until = () => endsAt;
  let start;
  const started = new Promise((resolve) => (start = resolve));
  const ready = [];
  const withSignals = (target) => {
    const signals = { ...target, start: started };
    ready.push(new Promise((resolve) => (signals.ready = resolve)));
    return signals;
  };
  const probing = probes.map((target) => probe(withSignals(target), { until, intervalMs: probeIntervalMs, release, ids }));
  const viewerTimes = {};
  const viewing = viewers.flatMap(({ count, ...target }) =>
    Array.from({ length: count }, () => viewer(withSignals(target), until, viewerTimes)),
  );
  await Promise.race([Promise.all(ready), Promise.all([...probing, ...viewing])]);
  endsAt = performance.now() + seconds * 1_000;
  start();
  const loads = await Promise.all(load.map((group) => sendLoad(group, seconds, release, ids)));
  const probed = await Promise.all(probing);
  await Promise.all(viewing);
  const { failed = 0, ...times } = viewerTimes;
  return {
    load: loads,
    probes: {
      accept: summary(probed.flatMap(({ accepted }) => accepted)),
      visible: summary(probed.flatMap(({ visible }) => visible)),
      allStreams: summary(probed.flatMap(({ allStreams }) => allStreams)),
      endedStreams: probed.reduce((sum, { ended }) => sum + ended, 0),
    },
    viewers: { failed, ...Object.fromEntries(Object.entries(times).map(([name, list]) => [name, summary(list)])) },
    ids,
  };
}

/** Calls each address several times, one after the other, or `parallel` at a time. */
async function timeRequests({ requests, times, parallel = 1 }) {
  const results = [];
  for (const { name, path, cookie } of requests) {
    const answers = [];
    let left = times;
    await Promise.all(
      Array.from({ length: parallel }, async () => {
        while (left-- > 0) answers.push(await call("GET", path, { headers: { cookie } }));
      }),
    );
    const { text: last } = answers.at(-1);
    results.push({
      name,
      first: Math.round(answers[0].ms * 10) / 10,
      ...summary(answers.map(({ ms }) => ms)),
      failed: answers.filter(({ status }) => status !== 200).length,
      bytes: last.length,
    });
  }
  return results;
}

/** One request without a time limit, for deleting a project. */
function callOnce({ method, path, cookie }) {
  const startedAt = performance.now();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: PORT, method, path, headers: { cookie } }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, seconds: (performance.now() - startedAt) / 1_000 }));
    });
    req.on("error", reject);
    req.end();
  });
}

const modes = { accounts: createAccounts, load: runLoad, requests: timeRequests, once: callOnce };
const { mode, ...job } = JSON.parse(await text(process.stdin));
// Waits until everything is written, because the ids can be several megabytes.
process.stdout.write(JSON.stringify(await modes[mode](job)), () => process.exit(0));
