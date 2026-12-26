// @vitest-environment node
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";

const TOKEN = "dpu_secret-token";
interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}
const problem = (status: number, code: string, message: string, headers = {}): Reply => ({ status, headers, body: { error: { code, message } } });

let directory: string;
let script: string;
let build: string;
let server: Server;
let endpoint: string;
let builds = 0;
/** Answers for each file, one after the other. After that, uploads succeed. */
let replies: Record<string, Reply[]>;
let received: { file: string; release: string; authorization: string | undefined; body: string }[];

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "devpulse-upload-"));
  const tsc = join(createRequire(import.meta.url).resolve("typescript/package.json"), "../bin/tsc");
  execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", join(directory, "sdk")]);
  writeFileSync(join(directory, "package.json"), '{ "type": "module" }');
  script = join(directory, "sdk/upload.js");

  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url!, "http://localhost");
    const file = url.searchParams.get("file")!;
    const target = `${request.method} ${url.pathname} ${request.headers["content-encoding"]}`;
    const body = target === "PUT /api/source-maps gzip" ? gunzipSync(Buffer.concat(chunks)).toString() : target;
    received.push({ file, release: url.searchParams.get("release")!, authorization: request.headers.authorization, body });
    const { status, headers, body: answer } = replies[file]?.shift() ?? { status: 204 };
    response.writeHead(status, headers).end(answer === undefined ? undefined : JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);
afterAll(() => {
  server.close();
  rmSync(directory, { recursive: true, force: true });
});
beforeEach(() => {
  replies = {};
  received = [];
  build = join(directory, `build-${++builds}`);
  mkdirSync(build);
});

function addFiles(...files: string[]) {
  for (const file of files) {
    mkdirSync(dirname(join(build, file)), { recursive: true });
    writeFileSync(join(build, file), `content of ${file}`);
  }
}

function run(args: string[] = [build, "--release", "1.2.0", "--endpoint", endpoint], token: string | undefined = TOKEN) {
  const { DEVPULSE_UPLOAD_TOKEN: _, ...env } = process.env;
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(process.execPath, [script, ...args], { env: { ...env, ...(token && { DEVPULSE_UPLOAD_TOKEN: token }) } }, (error, stdout, stderr) => {
      const output = stdout + stderr;
      expect(output).not.toContain(TOKEN);
      resolve({ code: error ? Number(error.code) : 0, output });
    });
  });
}

test("uploads the maps of all JavaScript files under their path in the build folder", async () => {
  addFiles("index.js", "index.js.map", "assets/a b.mjs.map", "server/x.cjs.map", "style.css.map", "node_modules/lib/x.js.map");
  const { code, output } = await run();
  expect(code).toBe(0);
  expect(received).toEqual(
    ["assets/a b.mjs", "index.js", "server/x.cjs"].map((file) => ({
      file,
      release: "1.2.0",
      authorization: `Bearer ${TOKEN}`,
      body: `content of ${file}.map`,
    })),
  );
  expect(output).toContain("Uploaded  assets/a b.mjs\n");
  expect(output).toContain("3 of 3 source maps uploaded for release 1.2.0.");
  expect(existsSync(join(build, "index.js.map"))).toBe(true);
});

test("tries again after temporary failures", async () => {
  addFiles("a.js.map");
  const soon = { "retry-after": "0" };
  replies["a.js"] = [problem(503, "busy", "Busy", soon), problem(429, "rate_limited", "Too many", soon), { status: 500 }];
  expect((await run()).code).toBe(0);
  expect(received).toHaveLength(4);
}, 15_000);

test("gives up in the end, reports every file and fails", async () => {
  addFiles("a.js.map", "b.js.map", "c.js.map");
  replies["a.js"] = Array.from({ length: 9 }, () => problem(503, "busy", "Busy", { "retry-after": "0" }));
  replies["b.js"] = [problem(400, "invalid_source_map", "The source map has no valid mappings")];
  const { code, output } = await run([build, "--release", "1", "--endpoint", endpoint, "--delete"]);
  expect(code).toBe(1);
  expect(received.map(({ file }) => file)).toEqual(["a.js", "a.js", "a.js", "a.js", "a.js", "b.js", "c.js"]);
  expect(output).toContain("Failed    a.js: Busy (503)");
  expect(output).toContain("Failed    b.js: The source map has no valid mappings (400)");
  expect(output).toContain("Uploaded  c.js");
  expect(existsSync(join(build, "c.js.map"))).toBe(true);
});

test("deletes the maps only when asked, and skips empty ones", async () => {
  addFiles("a.js", "a.js.map", "empty.js.map");
  replies["empty.js"] = [problem(400, "empty_source_map", "The source map is empty")];
  const { code, output } = await run([build, "--release", "1", "--endpoint", `${endpoint}/`, "--delete"]);
  expect(code).toBe(0);
  expect(output).toContain("Skipped   empty.js");
  expect(existsSync(join(build, "a.js"))).toBe(true);
  expect(existsSync(join(build, "a.js.map"))).toBe(false);
  expect(existsSync(join(build, "empty.js.map"))).toBe(false);
});

test.each([
  ["an invalid token", problem(401, "invalid_upload_token", "The upload token is no longer valid"), "no longer valid (401)"],
  ["full storage", problem(403, "source_maps_full", "The limit is reached"), "The limit is reached (403)"],
  ["a redirect", { status: 307, headers: { location: "https://other.example.com" } }, "The endpoint redirects"],
  ["another server", { status: 200, body: "<html>" }, "does not answer like a DevPulse server"],
])("stops at the first file with %s", async (_name, reply, message) => {
  addFiles("a.js.map", "b.js.map");
  replies["a.js"] = [reply];
  const { code, output } = await run();
  expect(code).toBe(1);
  expect(output).toContain(message);
  expect(received).toHaveLength(1);
});

test("explains wrong use without repeating a token", async () => {
  addFiles("a.js.map");
  const valid = ["--release", "1", "--endpoint", endpoint];
  const cases: [string[], string, string?][] = [
    [[], "Name one build folder"],
    [[build, "--endpoint", endpoint], "The release is missing"],
    [[build, "--release", "1", "--endpoint", "shop.example.com"], "The endpoint is missing"],
    [[build, ...valid, `--token=${TOKEN}`], "unknown or incomplete option"],
    [[build, TOKEN, ...valid], "Name one build folder"],
    [[join(build, "missing"), ...valid], "There is no folder"],
    [[build, ...valid], "DEVPULSE_UPLOAD_TOKEN is not set", ""],
    [[build, ...valid], "does not hold an upload token", `${TOKEN}\nx`],
  ];
  const results = await Promise.all(cases.map(([args, , token]) => run(args, token)));
  for (const [index, { code, output }] of results.entries()) {
    expect(code).toBe(1);
    expect(output).toContain(cases[index]![1]);
  }
  expect(received).toEqual([]);
}, 20_000);

test("fails when there is nothing to upload, or a map is too large", async () => {
  expect((await run()).output).toContain("There are no source maps");
  writeFileSync(join(build, "big.js.map"), Buffer.alloc(31 * 1024 * 1024));
  const { code, output } = await run();
  expect(code).toBe(1);
  expect(output).toContain("larger than the limit of 30 MB");
  expect(received).toEqual([]);
});
