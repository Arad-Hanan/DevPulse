import { randomBytes, randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { encodedMappings, TraceMap, type SourceMapSegment } from "@jridgewell/trace-mapping";
import { eventStackSchema, sourceMapSettingsSchema } from "@devpulse/shared";
import { symbols } from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { MAX_PROJECT_BYTES } from "../src/modules/source-maps/source-maps.service.js";
import { app, closeConnections, loggedInAgent } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof loggedInAgent>>;

let owner: Agent;
let stranger: Agent;
let project: { id: string; apiKey: string };
let settings: string;
let token: string;

beforeAll(async () => {
  [owner, stranger] = await Promise.all([loggedInAgent(), loggedInAgent()]);
});
beforeEach(async () => {
  project = (await owner.post("/api/projects").send({ name: "Shop" })).body;
  settings = `/api/projects/${project.id}/source-maps`;
  token = await createToken();
});
// One user can have only a limited number of projects.
afterEach(async () => {
  await prisma.project.deleteMany({ where: { id: project.id } });
});
afterAll(closeConnections);

const createToken = async (): Promise<string> => (await owner.post(`${settings}/token`)).body.token;

const encode = (mappings: SourceMapSegment[][]) =>
  encodedMappings(new TraceMap({ version: 3, names: [], sources: [], mappings }));

const CODE = `export function pay(cart) {
  const total = sum(cart);
  throw new Error(total);
}`;

/** One line of minified code: columns 0 to 9 are line 2 of the source, 10 to 19 line 3, and the rest has no source. */
const mappings = encode([[[0, 0, 1, 16], [10, 0, 2, 2], [20]]]);
const mapOf = (source: string, sourcesContent: string[] | undefined = [CODE]) => ({
  version: 3,
  names: [],
  sources: [source],
  sourcesContent,
  mappings,
});
const MAP = mapOf("../../src/cart.ts");

interface Upload {
  release?: string;
  file?: string;
  auth?: string;
}
const upload = (map: unknown = MAP, { release = "1.0", file = "assets/index-DkX9a2bQ.js", auth = `Bearer ${token}` }: Upload = {}) =>
  request(app)
    .put("/api/source-maps")
    .query({ release, file })
    .set({ Authorization: auth, "Content-Type": "application/octet-stream" })
    .send(typeof map === "string" || Buffer.isBuffer(map) ? map : JSON.stringify(map));

async function createEvent(stackTrace: string | null, release: string | null = "1.0") {
  const now = new Date();
  const issue = await prisma.issue.create({
    data: { projectId: project.id, fingerprint: randomUUID(), title: "Error", firstSeen: now, lastSeen: now },
  });
  const event = await prisma.event.create({
    data: { id: randomUUID(), issueId: issue.id, message: "boom", stackTrace, release, timestamp: now },
  });
  return `/api/issues/${issue.id}/events/${event.id}/stack`;
}

async function translate(stackTrace: string | null, release?: string | null) {
  const res = await owner.get(await createEvent(stackTrace, release));
  expect(res.status).toBe(200);
  return eventStackSchema.parse(res.body);
}

const URL = "https://shop.example.com/assets/index-DkX9a2bQ.js";
const readSettings = async () => sourceMapSettingsSchema.parse((await owner.get(settings)).body);

describe("the upload token", () => {
  it("is shown once and stored only as a hash", async () => {
    expect(token).toMatch(/^dpu_[\w-]{43}$/);
    const row = await prisma.uploadToken.findUniqueOrThrow({ where: { projectId: project.id } });
    expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
    const res = await owner.get(settings);
    expect(res.body.token).toEqual({ createdAt: row.createdAt.toISOString() });
    expect(res.text).not.toContain(token);
    expect(res.text).not.toContain(row.hash);
    expect(JSON.stringify((await owner.get(`/api/projects/${project.id}`)).body)).not.toContain(row.hash);
  });

  it("stops working at once when it is replaced or removed", async () => {
    expect((await upload()).status).toBe(204);
    const old = token;
    token = await createToken();
    expect((await upload(MAP, { auth: `Bearer ${old}` })).status).toBe(401);
    expect((await upload()).status).toBe(204);
    expect((await owner.delete(`${settings}/token`)).status).toBe(204);
    expect((await upload()).status).toBe(401);
    expect(await readSettings()).toMatchObject({ token: null, files: 1 });
  });

  it("does not save an upload that was in progress when it was replaced", async () => {
    const original = prisma.uploadToken.findUnique.bind(prisma.uploadToken);
    vi.spyOn(prisma.uploadToken, "findUnique").mockImplementationOnce((async (args: never) => {
      const row = await original(args);
      await createToken();
      return row;
    }) as never);
    expect((await upload()).status).toBe(401);
    expect((await readSettings()).files).toBe(0);
  });

  it("cannot be replaced by the public API key, a session or a wrong token", async () => {
    for (const auth of ["", project.apiKey, `Bearer ${project.apiKey}`, `Basic ${token}`, `Bearer ${token}x`, "Bearer "]) {
      const res = await upload(MAP, { auth }).set("x-api-key", project.apiKey);
      expect([auth, res.status, res.body.error?.code]).toEqual([auth, 401, "invalid_upload_token"]);
    }
    const loggedIn = await owner.put("/api/source-maps").query({ release: "1", file: "a.js" }).send({});
    expect(loggedIn.status).toBe(401);
  });

  it("belongs to one project", async () => {
    await upload();
    const other = (await owner.post("/api/projects").send({ name: "Other" })).body;
    expect(await prisma.sourceMap.count({ where: { projectId: other.id } })).toBe(0);
    expect((await owner.get(`/api/projects/${other.id}/source-maps`)).body).toMatchObject({ token: null, files: 0 });
  });

  it("is not written to the log", () => {
    const lines: string[] = [];
    const stream = (logger as never as Record<symbol, NodeJS.WritableStream>)[symbols.streamSym]!;
    vi.spyOn(stream, "write").mockImplementation((line) => Boolean(lines.push(String(line))));
    logger.level = "info";
    logger.info({ req: { headers: { authorization: `Bearer ${token}` } } }, "request");
    logger.level = "silent";
    vi.restoreAllMocks();
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(token);
  });
});

describe("ownership", () => {
  it("answers 404 to other users and 401 to visitors, for the settings and for a stack", async () => {
    await upload();
    const stack = await createEvent(`Error\n    at a (${URL}:1:12)`);
    expect((await owner.get(stack)).body.stackTrace).toContain("cart.ts");
    for (const [client, status] of [[stranger, 404], [request(app), 401]] as const) {
      expect((await client.get(stack)).status).toBe(status);
      expect((await client.get(settings)).status).toBe(status);
      expect((await client.delete(settings)).status).toBe(status);
      expect((await client.post(`${settings}/token`)).status).toBe(status);
      expect((await client.delete(`${settings}/token`)).status).toBe(status);
    }
    expect((await upload()).status).toBe(204);
    expect((await readSettings()).files).toBe(1);
  });

  it("answers 404 for an event of another issue and for malformed ids", async () => {
    const first = await createEvent("x");
    const second = await createEvent("x");
    const [, , , issueId, , eventId] = first.split("/");
    expect((await owner.get(`/api/issues/${second.split("/")[3]}/events/${eventId}/stack`)).status).toBe(404);
    expect((await owner.get(`/api/issues/${issueId}/events/nope/stack`)).status).toBe(404);
    expect((await owner.get(`/api/issues/nope/events/${eventId}/stack`)).status).toBe(404);
  });

  it("does not use the maps of another project", async () => {
    await upload();
    project = (await owner.post("/api/projects").send({ name: "Other" })).body;
    expect(await translate(`Error\n    at a (${URL}:1:12)`)).toMatchObject({ stackTrace: null, reason: "no_maps" });
  });

  it("does not store the source code", async () => {
    await upload();
    const { content } = await prisma.sourceMap.findFirstOrThrow({ where: { projectId: project.id } });
    const text = gunzipSync(content).toString();
    expect(text).toContain("src/cart.ts");
    expect(text).not.toContain("throw new Error");
  });
});

describe("PUT /api/source-maps", () => {
  it("accepts a compressed map, and replaces one that is uploaded again", async () => {
    expect((await upload(mapOf("old.ts"))).status).toBe(204);
    const [before] = await prisma.sourceMap.findMany({ where: { projectId: project.id } });
    await prisma.sourceMap.updateMany({ where: { id: before!.id }, data: { uploadedAt: new Date(0) } });
    expect((await upload(gzipSync(JSON.stringify(MAP))).set("Content-Encoding", "gzip")).status).toBe(204);
    const maps = await prisma.sourceMap.findMany({ where: { projectId: project.id } });
    expect(maps).toHaveLength(1);
    expect(maps[0]!.uploadedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await translate(`    at a (${URL}:1:12)`)).stackTrace).toContain("src/cart.ts");
  });

  it("survives the same upload twice at the same time", async () => {
    const replies = await Promise.all([upload(), upload()]);
    expect(replies.map((res) => res.status)).toEqual([204, 204]);
    expect((await readSettings()).files).toBe(1);
  });

  it("limits the uploads of a project at the same time", async () => {
    const replies = await Promise.all(Array.from({ length: 5 }, (_, n) => upload(MAP, { file: `${n}.js` })));
    const refused = replies.filter((res) => res.status !== 204);
    expect(refused.length).toBeGreaterThan(0);
    for (const res of refused) expect([res.status, res.headers["retry-after"]]).toEqual([503, "2"]);
    expect((await upload()).status).toBe(204);
  });

  it.each([
    ["no release", { release: " " }],
    ["no file", { file: "" }],
    ["a path to a parent folder", { file: "../a.js" }],
    ["a NUL character", { file: "a\0.js" }],
  ])("rejects %s", async (_name, target) => {
    expect((await upload(MAP, target)).status).toBe(400);
  });

  it.each([
    ["text", "<!doctype html>", /not valid JSON/],
    ["deep nesting", "[".repeat(1_000_000), /not valid JSON/],
    ["null", "null", /version 3/],
    ["an old version", { ...MAP, version: 2 }, /version 3/],
    ["no mappings", { ...MAP, mappings: undefined }, /no valid mappings/],
    ["other characters in the mappings", { ...MAP, mappings: "AAAA,é!" }, /no valid mappings/],
    ["sources that are not text", { ...MAP, sources: [{}] }, /list of sources/],
    ["empty mappings", { ...MAP, mappings: ";;" }, /empty/],
    ["mappings to a source that does not exist", { ...MAP, sources: [] }, /empty/],
    ["too many lines", { ...MAP, mappings: `AAAA${";".repeat(5_000_000)}` }, /too many mappings/],
    ["a section at a huge line", { version: 3, sections: [{ offset: { line: 1e9, column: 0 }, map: MAP }] }, /invalid position/],
    ["a section at a line before", { version: 3, sections: [{ offset: { line: 5, column: 0 }, map: MAP }, { offset: { line: 1, column: 0 }, map: MAP }] }, /not in order/],
    ["nested sections", { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { version: 3, sections: [] } }] }, /no valid mappings/],
    ["invalid sections", { version: 3, sections: [null] }, /invalid section/],
  ])("rejects %s", async (_name, map, message) => {
    const res = await upload(map);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(message);
    expect((await readSettings()).files).toBe(0);
  });

  it("survives a map that takes more memory than it may", async () => {
    const res = await upload(gzipSync(`[${'{"30":{"30":0}},'.repeat(1_750_000)}0]`)).set("Content-Encoding", "gzip");
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("The source map is too complex to read");
    expect((await upload()).status).toBe(204);
  }, 30_000);

  it("rejects an empty body, and more than 30 MB also when compressed", async () => {
    expect((await upload("")).status).toBe(400);
    const res = await upload(gzipSync(Buffer.alloc(31 * 1024 * 1024))).set("Content-Encoding", "gzip");
    expect(res.status).toBe(413);
  });

  it("refuses more than a project may store, but still replaces and accepts after a deletion", async () => {
    await upload();
    await prisma.sourceMap.updateMany({ where: { projectId: project.id }, data: { size: MAX_PROJECT_BYTES } });
    const res = await upload(MAP, { file: "other.js" });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "source_maps_full", message: expect.stringContaining("limit of 200 MB") });
    expect((await readSettings()).bytes).toBe(MAX_PROJECT_BYTES);
    expect((await upload()).status).toBe(204);

    await prisma.sourceMap.updateMany({ where: { projectId: project.id }, data: { size: MAX_PROJECT_BYTES } });
    expect((await owner.delete(settings)).status).toBe(204);
    expect(await readSettings()).toMatchObject({ files: 0, releases: 0, bytes: 0, token: expect.any(Object) });
    expect((await upload(MAP, { file: "other.js" })).status).toBe(204);
  });

  it("deletes the maps and the token with the project", async () => {
    await upload();
    expect((await owner.delete(`/api/projects/${project.id}`)).status).toBe(204);
    expect(await prisma.sourceMap.count({ where: { projectId: project.id } })).toBe(0);
    expect((await upload()).status).toBe(401);
  });
});

describe("GET /api/issues/:issueId/events/:eventId/stack", () => {
  it("translates stacks of Chrome, Firefox and Safari in their own format", async () => {
    await upload();
    const chrome = `Error: boom\n    at e (${URL}:1:11)\n    at async t (${URL}:1:10)\n    at ${URL}:1:1\n    at native`;
    expect(await translate(chrome)).toEqual({
      stackTrace: "Error: boom\n    at pay (src/cart.ts:3:3)\n    at async pay (src/cart.ts:2:17)\n    at pay (src/cart.ts:2:17)\n    at native",
      reason: null,
      minified: true,
      file: null,
    });
    expect((await translate(`e@${URL}:1:11\n@${URL}:1:1\n`)).stackTrace).toBe("pay@src/cart.ts:3:3\npay@src/cart.ts:2:17\n");
    expect((await translate(`${URL}:1:11\n[native code]`)).stackTrace).toBe("pay@src/cart.ts:3:3\n[native code]");
  });

  it("translates paths of Node.js, also on Windows", async () => {
    await upload(MAP, { file: "server/index.js" });
    const stack = "Error: boom\n    at a (/srv/app/dist/server/index.js:1:11)\n    at b (C:\\app\\dist\\server\\index.js:1:11)\n    at c (file:///srv/dist/server/index.js:1:11)";
    expect((await translate(stack)).stackTrace).toBe(`Error: boom${"\n    at pay (src/cart.ts:3:3)".repeat(3)}`);
  });

  it("keeps lines that it cannot translate", async () => {
    await upload();
    const kept = [
      "Error: see user@example.com:1:2",
      `    at a (${URL}:1:21)`,
      `    at a (${URL}:7:1)`,
      `    at a (${URL}:1:0)`,
      "    at a (https://cdn.example.com/lib.js:1:11)",
      `    at eval (eval at a (${URL}:1:11), <anonymous>:1:1)`,
      `    at ${"x".repeat(1_100)} (${URL}:1:11)`,
    ].join("\n");
    expect((await translate(`${kept}\n    at a (${URL}:1:11)`)).stackTrace).toBe(`${kept}\n    at pay (src/cart.ts:3:3)`);
  });

  it("keeps the reported name when the map has no source code", async () => {
    await upload(mapOf("webpack://shop/./src/cart.ts?1a2b", undefined));
    await prisma.sourceMap.updateMany({ where: { projectId: project.id }, data: { release: "2.0" } });
    await upload({ ...mapOf("webpack://shop/./src/cart.ts?1a2b"), sourcesContent: undefined });
    expect((await translate(`    at new e (${URL}:1:11)`)).stackTrace).toBe("    at new e (src/cart.ts:3:3)");
  });

  it("prefers the longest name that matches whole folders", async () => {
    await upload(mapOf("short.ts"), { file: "index.js" });
    await upload(mapOf("long.ts"), { file: "admin/index.js" });
    await upload(mapOf("wrong.ts"), { file: "x/admin/index.js" });
    await upload(mapOf("spaced.ts"), { file: "my app/index.js" });
    const at = async (path: string) => (await translate(`    at https://a.example.com/${path}:1:11`)).stackTrace;
    expect(await at("v1/admin/index.js")).toContain("long.ts");
    expect(await at("v1/superadmin/index.js")).toContain("short.ts");
    expect(await at("my%20app/index.js?v=1")).toContain("spaced.ts");
    expect(await at("bad%/index.js")).toContain("short.ts");
    expect(await at("%00/index.js")).toContain("short.ts");
    expect(await at("myindex.js")).toBeNull();
  });

  it("uses only maps of the event's release", async () => {
    await upload(mapOf("one.ts"), { release: "1.0" });
    await upload(mapOf("two.ts"), { release: " 2.0 " });
    expect((await translate(`    at ${URL}:1:11`, "1.0")).stackTrace).toContain("one.ts");
    expect((await translate(`    at ${URL}:1:11`, "2.0")).stackTrace).toContain("two.ts");
  });

  it("matches a long release, which is cut in both places", async () => {
    const release = "r".repeat(250);
    await upload(MAP, { release });
    expect((await translate(`    at ${URL}:1:11`, release.slice(0, 200))).reason).toBeNull();
  });

  it("reads maps with sections", async () => {
    const section = (line: number, column: number, source: string) => ({ offset: { line, column }, map: mapOf(source) });
    await upload({ version: 3, sections: [section(0, 0, "a.ts"), section(0, 15, "b.ts"), section(2, 5, "c.ts")] });
    const at = async (position: string) => (await translate(`    at ${URL}:${position}`)).stackTrace;
    expect(await at("1:11")).toBe("    at pay (a.ts:3:3)");
    expect(await at("1:16")).toBe("    at pay (b.ts:2:17)");
    expect(await at("3:16")).toBe("    at pay (c.ts:3:3)");
  });

  it("says why nothing was translated", async () => {
    const stack = `Error: boom\n    at a (${URL}:1:11)`;
    const nothing = { stackTrace: null, minified: true, file: null };
    expect(await translate(null)).toEqual({ ...nothing, reason: "no_frames", minified: false });
    expect(await translate("Error: boom")).toEqual({ ...nothing, reason: "no_frames", minified: false });
    expect(await translate(stack, null)).toEqual({ ...nothing, reason: "no_release" });
    expect(await translate(stack)).toEqual({ ...nothing, reason: "no_maps", file: "/assets/index-DkX9a2bQ.js" });
    await upload(MAP, { file: "assets/index-xyz.js" });
    expect(await translate(stack)).toEqual({ ...nothing, reason: "no_match", file: "/assets/index-DkX9a2bQ.js" });
    await upload();
    expect(await translate(`    at a (${URL}:9:1)`)).toEqual({ ...nothing, reason: "no_position", file: "/assets/index-DkX9a2bQ.js" });
  });

  it("does not call ordinary Node.js code minified", async () => {
    const stack = "Error: boom\n    at pay (/srv/app/dist/cart.js:12:9)\n    at x (/srv/app/node_modules/pg/index.js:1:4000)\n    at node:internal/x:1:900";
    expect(await translate(stack)).toMatchObject({ reason: "no_maps", minified: false });
    expect((await translate("Error\n    at a (/srv/app/dist/bundle.js:1:4000)")).minified).toBe(true);
  });

  it("copes with a long stack of many files, and answers several requests at once", async () => {
    for (let n = 0; n < 3; n++) await upload(mapOf(`${n}.ts`), { file: `${n}.js` });
    const lines = Array.from({ length: 900 }, (_, n) => `    at a (https://a.example.com/${n % 40}.js:1:11)`);
    const stack = await createEvent(lines.join("\n"));
    const replies = await Promise.all(Array.from({ length: 6 }, () => owner.get(stack)));
    for (const { body } of replies) expect(body.stackTrace.split("\n").slice(0, 4)).toEqual([0, 1, 2].map((n) => `    at pay (${n}.ts:3:3)`).concat(lines[3]!));
  });
});

describe("a map that ends the process", () => {
  it("fails alone, and the next one is read", async () => {
    // Content that cannot be decompressed ends the process, as running out of memory would.
    await upload();
    await prisma.sourceMap.updateMany({ where: { projectId: project.id }, data: { content: new Uint8Array(randomBytes(50)) } });
    const stack = await createEvent(`    at ${URL}:1:11`);
    const [broken, fine] = await Promise.all([owner.get(stack), upload(MAP, { file: "other.js" })]);
    expect(broken.status).toBe(503);
    expect(fine.status).toBe(204);
    await upload();
    expect((await owner.get(stack)).body.stackTrace).toContain("cart.ts");
  });
});
