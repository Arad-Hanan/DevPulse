// Runs one scenario on the running stack: npm run load -- <scenario> [options]. See README.md.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  compose,
  generate,
  inContainer,
  loadState,
  queueLength,
  report,
  round,
  sql,
  watchContainers,
} from "./docker.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: "string", default: "30" },
    rates: { type: "string", default: "100,250,500,1000,1500,2000,3000" },
    events: { type: "string", default: "10000" },
    repeat: { type: "string", default: "1" },
    streams: { type: "string", default: "300" },
    viewers: { type: "string", default: "0" },
    rate: { type: "string", default: "50" },
    big: { type: "boolean", default: false },
    explain: { type: "boolean", default: false },
  },
});
const seconds = Number(values.seconds);
const repeat = Number(values.repeat);

const { accounts, bigProjectId } = loadState();
/** The first account holds the large project, and the second one the probes. Load comes from the others. */
const [bigAccount, probeAccount, ...loadAccounts] = accounts;
const target = (account, index) => ({ projectId: account.projects[index].id, apiKey: account.projects[index].apiKey, cookie: account.cookie });
const probes = [0, 1, 2, 3].map((index) => target(probeAccount, index));
const loadKeys = loadAccounts.flatMap(({ projects }) => projects.map(({ apiKey }) => apiKey));

const usage = (containers) =>
  Object.entries(containers).map(([name, { cpu, maxCpu, maxMb }]) => `${name} ${cpu} (max ${maxCpu}) CPU ${maxMb} MiB`).join(", ");
const times = (value) => (value ? `p50 ${value.p50}  p95 ${value.p95}  p99 ${value.p99}  max ${value.max} ms (n=${value.n})` : "-");

/** How many of the accepted events are not in the database. */
async function countMissing(ids) {
  if (ids.length === 0) return 0;
  const [[missing]] = await sql(
    `CREATE TEMP TABLE accepted (id uuid);\nCOPY accepted FROM STDIN;\n${ids.join("\n")}\n\\.\n` +
      `SELECT count(*) FROM accepted LEFT JOIN "Event" USING (id) WHERE "Event".id IS NULL;`,
  );
  return Number(missing);
}

/** Runs a load job, waits until all its events are saved, and checks that none is missing. */
async function measure(job) {
  const release = `load-${randomUUID()}`;
  const watch = await watchContainers();
  const work = generate({ mode: "load", release, ...job });
  // The probes may go on for longer than the load, until their last event is saved.
  const watched = sleep(job.seconds * 1_000).then(() => watch.stop());
  const queue = [];
  let answer;
  const answered = work.then((value) => (answer = value));
  do {
    queue.push({ at: performance.now(), left: await queueLength() });
    await Promise.race([sleep(500), answered]);
  } while (!answer || queue.at(-1).left > 0);
  const { ids, ...result } = await answered;
  const longest = queue.reduce((most, sample) => (sample.left > most.left ? sample : most));
  // Too short to measure when the queue never grew.
  const emptyAfter =
    longest.left < 500 ? null : round((queue.find(({ at, left }) => at > longest.at && left === 0).at - longest.at) / 1_000, 1);
  return {
    ...result,
    longestQueue: longest.left,
    emptyAfter,
    acceptedInAll: ids.length,
    missing: await countMissing(ids),
    containers: await watched,
  };
}

function print(title, { load, probes: probed, viewers, longestQueue, emptyAfter, acceptedInAll, missing, containers }) {
  console.log(`\n${title}`);
  for (const group of load) console.log(`  load      ${group.acceptedPerSecond}/s accepted, answers ${JSON.stringify(group.statuses)}, ${times(group.latency)}`);
  console.log(`  accepted  ${times(probed.accept)}`);
  console.log(`  visible   ${times(probed.visible)}`);
  if (viewers.issues) console.log(`  viewers   list ${times(viewers.issues)}, chart ${times(viewers.stats)}, failed ${viewers.failed}`);
  console.log(`  queue     longest ${longestQueue}, ${emptyAfter === null ? "" : `empty ${emptyAfter}s later, ${Math.round(longestQueue / emptyAfter)}/s; `} ${acceptedInAll} accepted, ${missing} missing`);
  console.log(`  usage     ${usage(containers)}`);
}

/** Rising load, spread over 360 projects with 20 issues each. */
async function ingest() {
  const steps = [];
  for (let run = 0; run < repeat; run++) {
    for (const rate of values.rates.split(",").map(Number)) {
      const step = { rate, ...(await measure({ seconds, probes, load: [{ apiKeys: loadKeys, rate, issues: 20 }] })) };
      print(`${rate} events/s for ${seconds}s`, step);
      steps.push(step);
    }
  }
  return { steps };
}

/** Puts events straight into the queue with the application's own code, because the limits would make this take hours. */
async function fillQueue(events, projectIds, issues) {
  const script = `
    import { randomUUIDv7 } from "node:crypto";
    const { enqueueEvent } = await import("/app/backend/dist/queue/event-queue.js");
    const projectIds = process.env.PROJECTS.split(",");
    const letters = (n) => String(n).replace(/\\d/g, (digit) => "ghijklmnop"[digit]);
    const stackTrace = Array.from({ length: 12 }, (_, i) => "    at step (https://shop.example.com/assets/checkout/" + letters(i) + ".js:1:1)").join("\\n");
    const events = Number(process.env.EVENTS);
    for (let start = 0; start < events; start += 500) {
      await Promise.all(Array.from({ length: Math.min(500, events - start) }, (_, offset) => {
        const issue = (start + offset) % Number(process.env.ISSUES);
        return enqueueEvent({ id: randomUUIDv7(), projectId: projectIds[issue % projectIds.length], event: {
          type: "TypeError", message: "Backlog " + process.env.RUN + " " + letters(issue), stackTrace,
          browser: "Mozilla/5.0 Chrome/140.0", url: "https://shop.example.com/", environment: "production",
          payload: { cart: 3 }, timestamp: new Date().toISOString() } });
      }));
    }
    process.exit(0);`;
  const run = randomUUID().replace(/[^a-f]/g, "").slice(0, 7) + Date.now().toString().replace(/\d/g, (digit) => "ghijklmnop"[digit]);
  await inContainer("api", ["node", "--input-type=module"], script, { PROJECTS: projectIds.join(","), EVENTS: events, ISSUES: issues, RUN: run });
}

/** What the database sessions wait for, as a share of all samples in about 5 seconds. */
async function sampleWaits() {
  const rows = await sql(`SELECT coalesce(wait_event_type || ':' || wait_event, 'running'), count(*) FROM pg_stat_activity
    WHERE datname = 'devpulse' AND state <> 'idle' AND pid <> pg_backend_pid() GROUP BY 1 \\watch i=0.1 c=50`);
  const counts = {};
  let sum = 0;
  for (const [name, count] of rows) {
    if (count === undefined) continue;
    counts[name] = (counts[name] ?? 0) + Number(count);
    sum += Number(count);
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => [name, round((100 * count) / sum)]));
}

/** Empties a backlog that was made while the worker was stopped. */
async function backlog(name, events, projectIds, issues) {
  await compose(["stop", "worker"]);
  await fillQueue(events, projectIds, issues);
  await compose(["start", "worker"]);
  while ((await queueLength()) === events) await sleep(100);
  const from = { at: performance.now(), left: await queueLength() };
  const watch = await watchContainers();
  const sampled = sampleWaits();
  let to = from;
  for (;;) {
    await sleep(200);
    const left = await queueLength();
    const at = performance.now();
    if (left === 0) break;
    to = { at, left };
  }
  const containers = watch.stop();
  const waits = await sampled;
  if (to === from) throw new Error("The queue was empty too soon to measure. Use more --events");
  const perSecond = Math.round(((from.left - to.left) / (to.at - from.at)) * 1_000);
  console.log(`\n${name}: ${perSecond} events/s\n  usage     ${usage(containers)}\n  database sessions (%)  ${JSON.stringify(waits)}`);
  return { name, events, perSecond, waits, containers };
}

async function worker() {
  const events = Number(values.events);
  const ids = loadAccounts.flatMap(({ projects }) => projects.map(({ id }) => id));
  const runs = [];
  for (let i = 0; i < repeat; i++) {
    runs.push(await backlog("One issue", events, ids.slice(0, 1), 1));
    runs.push(await backlog("1,000 issues in 100 projects", events, ids.slice(0, 100), 1_000));
    runs.push(await backlog("A new issue each time", events, ids.slice(0, 100), events));
  }
  return { runs };
}

/** The probes stand for quiet projects while others are very busy. */
async function fairness() {
  const [busy] = loadAccounts;
  const busyKeys = busy.projects.map(({ apiKey }) => apiKey);
  const cases = [
    ["Nothing else happens", []],
    ["One project sends 1,000 events at once", [{ apiKeys: busyKeys.slice(0, 1), burst: 1_000, issues: 1 }]],
    ["One project sends 200/s, most of it above its limit", [{ apiKeys: busyKeys.slice(1, 2), rate: 200, issues: 1 }]],
    ["One account sends 20,000 events at once from 20 projects", [{ apiKeys: busyKeys, burst: 20_000, issues: 20 }]],
  ];
  const results = [];
  for (let i = 0; i < repeat; i++) {
    for (const [name, load] of cases) {
      const result = { name, ...(await measure({ seconds, probes, load, probeIntervalMs: 100 })) };
      print(name, result);
      results.push(result);
      // The limits count in windows of a minute.
      if (load.length > 0) await sleep(61_000);
    }
  }
  return { results };
}

const cursorAt = (time) => Buffer.from(JSON.stringify([time.toISOString(), "ffffffff-ffff-4fff-bfff-ffffffffffff"])).toString("base64url");

/** Pages of the dashboard for the project made by `npm run load:seed`. */
async function dashboard() {
  if (!bigProjectId) throw new Error("Fill the database first: npm run load:seed");
  const [[busiest, busiestCount]] = await sql(`SELECT id, count FROM "Issue" WHERE "projectId" = '${bigProjectId}' ORDER BY count DESC LIMIT 1`);
  console.log(`The busiest issue has ${busiestCount} events`);
  const { cookie } = bigAccount;
  const project = `/api/projects/${bigProjectId}`;
  const old = cursorAt(new Date(Date.now() - 15 * 86_400_000));
  const requests = [
    ["issue list", `${project}/issues`],
    ["issue list, 15 days back", `${project}/issues?cursor=${old}`],
    ["filter: resolved", `${project}/issues?status=RESOLVED`],
    ["filter: common environment", `${project}/issues?environment=production`],
    ["filter: environment that does not exist", `${project}/issues?environment=none`],
    ["search: common word", `${project}/issues?search=checkout`],
    ["search: one match", `${project}/issues?search=step%2077777`],
    ["search: no match", `${project}/issues?search=nothing%20like%20this`],
    ["list of environments", `${project}/environments`],
    ["event list of the busiest issue", `/api/issues/${busiest}/events`],
    ["event list, 15 days back", `/api/issues/${busiest}/events?cursor=${old}`],
    ["issue chart, 30 days", `/api/issues/${busiest}/stats?period=30d&timeZone=Europe%2FParis`],
    ["project chart, 24 hours", `${project}/stats?period=24h&timeZone=Europe%2FParis`],
    ["project chart, 7 days", `${project}/stats?period=7d&timeZone=Europe%2FParis`],
    ["project chart, 30 days", `${project}/stats?period=30d&timeZone=Europe%2FParis`],
  ].map(([name, path]) => ({ name, path, cookie }));
  if (values.explain) return explain(requests);

  const watch = await watchContainers();
  const alone = await generate({ mode: "requests", requests, times: 20 });
  const parallel = await generate({ mode: "requests", requests: requests.slice(-4), times: 32, parallel: 8 });
  const containers = watch.stop();
  const show = ({ name, first, p50, p95, max, failed }) => ({ name, first, p50, p95, max, failed });
  console.log("One request at a time, ms");
  console.table(alone.map(show));
  console.log("8 requests at a time, ms");
  console.table(parallel.map(show));
  console.log(usage(containers));
  return { alone, parallel, containers };
}

/** Prints the real plans of the slow requests, which PostgreSQL writes to its log. */
async function explain(requests) {
  const names = ["session_preload_libraries", "auto_explain.log_min_duration", "auto_explain.log_analyze", "auto_explain.log_buffers", "auto_explain.log_timing"];
  await sql(`LOAD 'auto_explain'; ALTER SYSTEM SET session_preload_libraries = 'auto_explain'; ALTER SYSTEM SET auto_explain.log_min_duration = 40; ALTER SYSTEM SET auto_explain.log_analyze = on;
    ALTER SYSTEM SET auto_explain.log_buffers = on; ALTER SYSTEM SET auto_explain.log_timing = off; SELECT pg_reload_conf();`);
  try {
    // Old connections do not have the library.
    await sql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'devpulse' AND pid <> pg_backend_pid()`);
    await sleep(1_000);
    const since = new Date().toISOString();
    await generate({ mode: "requests", requests, times: 1 });
    await sleep(500);
    console.log(await compose(["logs", "--no-log-prefix", "--since", since, "postgres"]));
  } finally {
    await sql(`${names.map((name) => `ALTER SYSTEM RESET ${name};`).join("\n")}\nSELECT pg_reload_conf();`);
  }
  return {};
}

/** Many open streams on one project that gets 16 new issues a second, while other projects also send. */
async function streams() {
  const count = Number(values.streams);
  const viewed = target(probeAccount, 4);
  const big = { projectId: bigProjectId, cookie: bigAccount.cookie, apiKey: bigAccount.projects[0].apiKey };
  const viewers = Number(values.viewers);
  if (values.big && !bigProjectId) throw new Error("Fill the database first: npm run load:seed");
  const viewedProject = values.big ? big : target(loadAccounts[0], 0);
  const load = [{ apiKeys: loadKeys.slice(20), rate: Number(values.rate), issues: 20 }];
  // Without a change nothing is reloaded.
  if (viewers > 0) load.push({ apiKeys: [viewedProject.apiKey], rate: 10, issues: 20 });
  const results = [];
  for (let i = 0; i < repeat; i++) {
    const result = await measure({
      seconds,
      probes: count > 0 ? [{ ...viewed, count }] : probes,
      probeIntervalMs: count > 0 ? 65 : 250,
      load,
      viewers: viewers > 0 ? [{ ...viewedProject, count: viewers }] : [],
    });
    print(`${count} streams on one project, ${viewers} open project pages, ${values.rate} events/s in other projects`, result);
    if (count > 0) console.log(`  streams   ${times(result.probes.allStreams)}, ended early ${result.probes.endedStreams}`);
    results.push(result);
  }
  return { streams: count, viewers, big: values.big, results };
}

/** Probes other projects until `work` has finished. */
async function probeDuring(work) {
  const rounds = [];
  let done = false;
  const finished = work.finally(() => (done = true));
  while (!done) rounds.push((await generate({ mode: "load", seconds: 10, probes, release: "during", probeIntervalMs: 200 })).probes.visible);
  return { result: await finished, visible: rounds };
}

/** Deletes the large project through the API. Run `npm run load:seed` before it. */
async function deletion() {
  if (!bigProjectId) throw new Error("Fill the database first: npm run load:seed");
  const before = (await generate({ mode: "load", seconds: 10, probes, release: "before", probeIntervalMs: 200 })).probes.visible;
  const [[events]] = await sql(`SELECT count(*) FROM "Event" JOIN "Issue" ON "Issue".id = "issueId" WHERE "projectId" = '${bigProjectId}'`);
  const watch = await watchContainers();
  const { result, visible } = await probeDuring(generate({ mode: "once", method: "DELETE", path: `/api/projects/${bigProjectId}`, cookie: bigAccount.cookie }));
  const containers = watch.stop();
  console.log(`Deleted ${events} events in ${round(result.seconds, 1)}s, status ${result.status}`);
  console.log(`  visible before  ${times(before)}`);
  for (const value of visible) console.log(`  visible during  ${times(value)}`);
  console.log(`  usage     ${usage(containers)}`);
  return { events: Number(events), ...result, before, visible, containers };
}

/** Waits for the hourly cleaning, which starts a minute after the worker. */
async function retention() {
  const cutoff = `now() - (SELECT ${Number(loadState()["retention-days"])} * interval '1 day')`;
  const countOld = async () => Number((await sql(`SELECT count(*) FROM "Event" WHERE timestamp < ${cutoff}`))[0][0]);
  const old = await countOld();
  if (old === 0) throw new Error("Nothing to delete. See README.md");
  await compose(["restart", "worker"]);
  const since = new Date().toISOString();
  await sleep(55_000);
  const watch = await watchContainers();
  const findLine = async () => /^.*Deleted old events.*$/m.exec(await compose(["logs", "--no-log-prefix", "--since", since, "worker"]))?.[0];
  const { result, visible } = await probeDuring(
    (async () => {
      for (;;) {
        const line = await findLine();
        if (line) return JSON.parse(line);
        await sleep(1_000);
      }
    })(),
  );
  const containers = watch.stop();
  const perSecond = Math.round(result.deleted / (result.durationMs / 1_000));
  console.log(`Deleted ${result.deleted} events in ${round(result.durationMs / 1_000, 1)}s, ${perSecond}/s`);
  for (const value of visible) console.log(`  visible during  ${times(value)}`);
  console.log(`  usage     ${usage(containers)}`);
  return { deleted: result.deleted, durationMs: result.durationMs, perSecond, visible, containers };
}

const scenarios = { ingest, worker, fairness, dashboard, streams, deletion, retention };
const scenario = scenarios[positionals[0]];
if (!scenario) throw new Error(`Usage: npm run load -- ${Object.keys(scenarios).join("|")}`);
report(positionals[0], await scenario());
