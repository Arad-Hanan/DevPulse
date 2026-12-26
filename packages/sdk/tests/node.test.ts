// @vitest-environment node
import { ingestEventSchema, type IngestEvent } from "@devpulse/shared";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { hideUserNames } from "../src/scrub.js";

const received = new Map<string, string[]>();
let directory: string;
let sdkUrl: string;
let server: Server;
let port: number;
let closedPort: number;
let runs = 0;

beforeAll(async () => {
  // The processes below need JavaScript. Building it here means they never test an outdated dist folder.
  directory = mkdtempSync(join(tmpdir(), "devpulse-sdk-"));
  const tsc = join(createRequire(import.meta.url).resolve("typescript/package.json"), "../bin/tsc");
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", join(directory, "sdk")]);
  writeFileSync(join(directory, "package.json"), '{ "type": "module" }');
  sdkUrl = pathToFileURL(join(directory, "sdk/node.js")).href;

  const unused = createServer().listen(0);
  await new Promise((resolve) => unused.once("listening", resolve));
  closedPort = (unused.address() as AddressInfo).port;
  await new Promise((resolve) => unused.close(resolve));

  // The first part of the path selects the behaviour, the second belongs to one test.
  server = createServer(async (request, response) => {
    const [, behaviour, id] = request.url!.split("/") as [string, string, string];
    let body = "";
    for await (const chunk of request) body += chunk;
    const bodies = received.get(id) ?? [];
    if (body) received.set(id, [...bodies, body]);
    if (behaviour === "silent") return;
    if (behaviour === "redirects") {
      response.writeHead(request.method === "POST" ? 302 : 200, { location: request.url }).end("{}");
      return;
    }
    if (behaviour === "recovers") {
      response.writeHead(bodies.length < 9 ? 503 : 202).end("{}");
      return;
    }
    response.writeHead(behaviour === "refuses" ? 401 : behaviour === "busy" ? 503 : 202).end("{}");
  });
  server.listen(0);
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  port = (server.address() as AddressInfo).port;
}, 60_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
});

interface RunOptions {
  behaviour?: "accepts" | "silent" | "refuses" | "busy" | "down" | "redirects" | "recovers";
  flags?: string[];
  /** For comparing with what Node.js does on its own. */
  withoutInit?: boolean;
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
  bodies: string[];
  /** Every body that is read must satisfy the server's contract. */
  events: IngestEvent[];
}

function run(code: string, { behaviour = "accepts", flags = [], withoutInit }: RunOptions = {}): Promise<Run> {
  const id = String(++runs);
  const script = join(directory, `app-${id}.mjs`);
  const endpoint = behaviour === "down" ? `http://localhost:${closedPort}` : `http://localhost:${port}/${behaviour}/${id}`;
  writeFileSync(
    script,
    `import { captureException, flush, init } from ${JSON.stringify(sdkUrl)};
const options = { apiKey: "key-1", endpoint: ${JSON.stringify(endpoint)} };
${withoutInit ? "" : "init(options);"}
${code}`,
  );
  const startedAt = performance.now();
  return new Promise((resolve) => {
    execFile(process.execPath, [...flags, script], { timeout: 15_000 }, (error, stdout, stderr) => {
      const bodies = received.get(id) ?? [];
      resolve({
        code: error ? Number(error.code) : 0,
        stdout,
        stderr: stderr.replaceAll("\r\n", "\n"),
        ms: performance.now() - startedAt,
        bodies,
        events: bodies.map((body) => ingestEventSchema.parse(JSON.parse(body))),
      });
    });
  });
}

const throwLater = 'setTimeout(() => { throw new TypeError("boom"); }, 5);';
const keepRunning = 'setTimeout(() => console.log("still running"), 200);';

test.concurrent("reports an uncaught exception, prints it and exits with code 1", async () => {
  const { code, stderr, stdout, events } = await run(
    `process.on("exit", (code) => console.log("exit", code)); ${throwLater} setInterval(() => {}, 1_000);`,
  );
  expect(code).toBe(1);
  expect(stdout).toBe("exit 1\n");
  expect(stderr).toContain("TypeError: boom\n    at Timeout._onTimeout");
  expect(stderr).toContain(`Node.js ${process.version}`);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "TypeError", message: "boom", payload: { runtime: expect.stringContaining(process.version) } });
  expect(events[0]!.stackTrace).toContain("app-");
});

test.concurrent("sends the environment and release from environment variables, and leaves out missing ones", async () => {
  const { events } = await run(`
    process.env.APP_ENV = "production";
    init({ ...options, environment: process.env.APP_ENV, release: process.env.APP_RELEASE });
    captureException(new Error("x"));
    await flush();`);
  expect(events[0]!.environment).toBe("production");
  expect(events[0]!.release).toBeUndefined();
});

test.concurrent("sends nothing that identifies the machine by default", async () => {
  const { bodies, events } = await run("captureException(new Error('x')); await flush();");
  expect(Object.keys(JSON.parse(bodies[0]!)).sort()).toEqual(["id", "message", "payload", "stackTrace", "timestamp", "type"]);
  expect(Object.keys(events[0]!.payload!)).toEqual(["runtime"]);
  expect(JSON.stringify(events[0]!.payload)).not.toContain(hostname());
});

test.concurrent.each([
  ["down", 0, 2_000],
  ["silent", 1_900, 4_500],
  ["busy", 0, 2_000],
  ["refuses", 0, 2_000],
] as const)("an uncaught exception ends the process in time when the server is %s", async (behaviour, min, max) => {
  const { code, stderr, ms } = await run(throwLater, { behaviour });
  expect(code).toBe(1);
  expect(stderr).toContain("TypeError: boom");
  expect(ms).toBeGreaterThan(min);
  expect(ms).toBeLessThan(max);
});

test.concurrent.each([
  ["thrown while loading", 'throw new Error("boom");'],
  ["a thrown string", 'setTimeout(() => { throw "boom"; }, 5);'],
  ["thrown undefined", "setTimeout(() => { throw undefined; }, 5);"],
  ["a rejection", 'Promise.reject(new Error("boom"));'],
  ["a rejection with a string", 'Promise.reject("boom");'],
])("reports once and ends like Node.js alone: %s", async (_name, code) => {
  const [alone, withSdk] = await Promise.all([run(code, { withoutInit: true }), run(code)]);
  expect(alone.code).toBe(1);
  expect(withSdk.code).toBe(1);
  expect(withSdk.events).toHaveLength(1);
  // Before that, Node.js shows the line of code that raised the error, which is the SDK's here.
  const description = alone.stderr.split("\n").find((line) => /^\w*(Error|Rejection): |^(boom|undefined)$|^Uncaught/.test(line));
  expect(description).toBeDefined();
  expect(withSdk.stderr.split("\n")).toContain(description);
});

const modes = ["strict", "throw", "warn", "warn-with-error-codes", "none"];
test.concurrent.each(
  modes.flatMap((mode) => [
    [mode, "a rejection", 'Promise.reject(new Error("boom"));'],
    [mode, "a rejection that the app handles", 'process.on("unhandledRejection", () => console.log("app")); Promise.reject(new Error("boom"));'],
    [mode, "an error while loading", 'throw new Error("boom");'],
  ]),
)("--unhandled-rejections=%s keeps its outcome for %s", async (mode, _name, code) => {
  const flags = [`--unhandled-rejections=${mode}`];
  const script = `${keepRunning} ${code}`;
  const [alone, withSdk] = await Promise.all([run(script, { flags, withoutInit: true }), run(script, { flags })]);
  expect({ code: withSdk.code, printed: withSdk.stderr.includes("boom") }).toEqual({
    code: alone.code,
    printed: alone.stderr.includes("boom"),
  });
  // Waiting for delivery gives other code of a crashing app a little more time.
  if (alone.code !== 1 || alone.stdout.includes("still running")) expect(withSdk.stdout).toBe(alone.stdout);
  expect(withSdk.events.length).toBeLessThanOrEqual(1);
});

test.concurrent.each(["on", "once"])("leaves the process alone when the app has its own handler, added with %s", async (method) => {
  const { code, stdout, stderr, events } = await run(
    `process.${method}("uncaughtException", (error) => console.log("app", error.message)); ${throwLater} ${keepRunning}`,
  );
  expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "app boom\nstill running\n", stderr: "" });
  expect(events).toHaveLength(1);
});

test.concurrent("reports an error once when it is captured and then thrown", async () => {
  const { code, events } = await run(`
    const error = new Error("same");
    captureException(error, { step: 1 });
    init(options);
    setTimeout(() => { throw error; }, 5);`);
  expect(code).toBe(1);
  expect(events).toHaveLength(1);
  expect(events[0]!.payload).toMatchObject({ step: 1 });
});

test.concurrent("runs the app's own monitor once", async () => {
  const { code, stdout } = await run(`process.on("uncaughtExceptionMonitor", () => console.log("monitor")); ${throwLater}`);
  expect({ code, stdout }).toEqual({ code: 1, stdout: "monitor\n" });
});

test.concurrent("does not report errors that follow the fatal one while it is delivered", async () => {
  const { code, stderr, events } = await run(
    'let count = 0; setInterval(() => { throw new Error("error " + ++count); }, 5);',
    { behaviour: "silent" },
  );
  expect(code).toBe(1);
  expect(stderr).toContain("Error: error 1\n");
  expect(events.map(({ message }) => message)).toEqual(["error 1"]);
});

test.concurrent("a second copy of the module replaces the handlers of the first", async () => {
  const { code, events } = await run(`
    const copy = await import(${JSON.stringify(sdkUrl)} + "?copy");
    copy.init(options);
    ${throwLater}`);
  expect(code).toBe(1);
  expect(events).toHaveLength(1);
});

test.concurrent.each(["down", "silent", "busy"] as const)(
  "a waiting event does not keep the process alive when the server is %s",
  async (behaviour) => {
    const { code, ms } = await run("captureException(new Error('x')); setTimeout(() => {}, 300);", { behaviour });
    expect(code).toBe(0);
    expect(ms).toBeLessThan(2_500);
  },
);

test.concurrent("an event sent over a reused connection does not keep the process alive either", async () => {
  const { code, ms, bodies } = await run(
    `captureException(new Error("1"));
    await flush();
    init({ ...options, endpoint: options.endpoint.replace("accepts", "silent") });
    captureException(new Error("2"));
    setTimeout(() => {}, 300);`,
  );
  expect({ code, sent: bodies.length }).toEqual({ code: 0, sent: 2 });
  expect(ms).toBeLessThan(2_500);
});

test.concurrent("flush waits for delivery", async () => {
  const { code, stdout, events } = await run(`
    for (let index = 0; index < 40; index++) captureException(new Error("error " + index));
    await flush(5_000);
    console.log("flushed");`);
  expect({ code, stdout }).toEqual({ code: 0, stdout: "flushed\n" });
  expect(events).toHaveLength(40);
});

test.concurrent.each([
  ["silent", 450, 2_500],
  // The next retry comes after the time limit, so there is nothing to wait for.
  ["down", 0, 450],
] as const)("flush respects its time limit when the server is %s", async (behaviour, min, max) => {
  const { code, stdout } = await run(
    `captureException(new Error("x"));
    const start = performance.now();
    await flush(500);
    console.log(performance.now() - start);`,
    { behaviour },
  );
  expect(code).toBe(0);
  expect(Number(stdout)).toBeGreaterThan(min);
  expect(Number(stdout)).toBeLessThan(max);
});

test.concurrent("flush without events, before init or with an odd time limit resolves at once", async () => {
  const { code, stdout, stderr } = await run(
    `await flush(); init(options); await flush(); await flush(NaN); await flush(-1); await flush(Infinity); console.log("ok");`,
    { withoutInit: true },
  );
  expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "ok\n", stderr: "" });
});

test.concurrent("beforeSend and the removal of secrets work in Node.js", async () => {
  const { events } = await run(`
    init({ ...options, beforeSend: (event) => (event.message === "noise" ? null : { ...event, message: event.message + "!" }) });
    captureException(new Error("noise"));
    captureException(new Error("signal"), { headers: { authorization: "Bearer s3cr3t" }, runtime: "mine" });
    await flush();`);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ message: "signal!", payload: { headers: { authorization: "[Removed]" }, runtime: "mine" } });
});

test.concurrent("hides user names in stack traces and messages", async () => {
  const { events } = await run(`
    const error = new Error("ENOENT: no such file, open '/home/ann/notes.txt'");
    error.stack = "Error: " + error.message + "\\n    at load (file:///Users/ann/app/load.js:3:4)";
    captureException(error);
    await flush();`);
  expect(events[0]!.stackTrace).toBe(
    "Error: ENOENT: no such file, open '/home/~/notes.txt'\n    at load (file:///Users/~/app/load.js:3:4)",
  );
});

test.each([
  ["at run (C:\\Users\\Ann Lee\\app\\main.js:1:2)", "at run (C:\\Users\\~\\app\\main.js:1:2)"],
  ["at file:///C:/Users/ann/app/main.js:1:2", "at file:///C:/Users/~/app/main.js:1:2"],
  ["at /home/ann/app/main.js:1:2", "at /home/~/app/main.js:1:2"],
  ["scandir '/Users/ann'", "scandir '/Users/~'"],
  ["GET https://shop.test/home/garden/3", "GET https://shop.test/home/garden/3"],
  ["at /srv/app/home/main.js:1:2", "at /srv/app/home/main.js:1:2"],
])("hides the user name in %s", (text, expected) => {
  expect(hideUserNames(text)).toBe(expected);
});

test("neither entry loads code or globals of the other", () => {
  const loadedFiles = (entry: string, files = new Set<string>()): Set<string> => {
    files.add(entry);
    for (const [, next] of readFileSync(join(directory, "sdk", entry), "utf8").matchAll(/from "\.\/(.+?)"/g)) {
      if (!files.has(next!)) loadedFiles(next!, files);
    }
    return files;
  };
  const source = (entry: string) => [...loadedFiles(entry)].map((file) => readFileSync(join(directory, "sdk", file), "utf8")).join("\n");
  expect(source("index.js")).not.toMatch(/"node:|\bprocess\./);
  expect(source("node.js")).not.toMatch(/\b(window|document|navigator|location)\./);
});

test("the published types and code do not refer to the private shared package", () => {
  for (const file of readdirSync(join(directory, "sdk"))) {
    expect(readFileSync(join(directory, "sdk", file), "utf8")).not.toContain("@devpulse/shared");
  }
});

test.concurrent.each([0, 3])("the app cannot hide a crash by calling process.exit(%i) during delivery", async (exitCode) => {
  const { code, stdout, stderr } = await run(
    `${throwLater} setTimeout(() => { console.log("done"); process.exit(${exitCode}); }, 300);`,
    { behaviour: "silent" },
  );
  expect({ code, stdout }).toEqual({ code: 1, stdout: "done\n" });
  expect(stderr.match(/TypeError: boom/g)).toHaveLength(1);
});

test.concurrent("many flushes during an outage do not use up the attempts", async () => {
  const { bodies } = await run(
    'captureException(new Error("x")); for (let i = 0; i < 10; i++) await flush(300);',
    { behaviour: "recovers" },
  );
  expect(bodies).toHaveLength(10);
});

test.concurrent("warns once when the endpoint redirects", async () => {
  const { stderr } = await run(
    'captureException(new Error("x")); captureException(new Error("y")); await flush();',
    { behaviour: "redirects" },
  );
  expect(stderr.match(/endpoint redirects/g)).toHaveLength(1);
});

test("shows the size of binary data instead of its content", async () => {
  const { events } = await run('captureException(new Error("x"), { file: Buffer.alloc(50_000_000), orderId: 1 }); await flush();');
  expect(events[0]!.payload).toMatchObject({ file: "[50000000 bytes]", orderId: 1 });
});
