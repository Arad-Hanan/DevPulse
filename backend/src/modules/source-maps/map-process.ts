import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HttpError } from "../../lib/http-error.js";
import { logger } from "../../lib/logger.js";
import type { MapResult, MapTask, Original, Position } from "./map-worker.js";

const TIMEOUT_MS = 10_000;
/** Enough for the largest map that is accepted. */
const MAX_MEMORY_MB = 512;
const WORKER_FILE = import.meta.url.endsWith(".ts") ? "./map-worker.ts" : "./map-worker.js";

interface Job {
  task: MapTask;
  resolve: (result: MapResult) => void;
  reject: (err: unknown) => void;
}

// Someone is waiting for a stack trace, but not for an upload, so stack traces come first.
const waiting = { locate: [] as Job[], read: [] as Job[] };
let busy = false;
let worker: ChildProcess | undefined;

function run(task: MapTask): Promise<MapResult> {
  return new Promise((resolve, reject) => {
    waiting[task.type].push({ task, resolve, reject });
    startNext();
  });
}

/** One task at a time, so that a map that breaks the process takes no other task with it. */
function startNext(): void {
  if (busy) return;
  const job = waiting.locate.shift() ?? waiting.read.shift();
  if (!job) return;
  busy = true;
  const child = (worker ??= startWorker());

  const finish = () => {
    clearTimeout(timer);
    child.off("message", succeed).off("error", fail).off("exit", failOnExit);
    busy = false;
    startNext();
  };
  const succeed = (result: unknown) => {
    job.resolve(result as MapResult);
    finish();
  };
  const fail = (err: Error) => {
    job.reject(err);
    worker = undefined;
    child.kill("SIGKILL");
    finish();
  };
  const failOnExit = (code: number | null, signal: string | null) =>
    fail(new Error(`The process ended with ${signal ?? `code ${code}`}`));
  const timer = setTimeout(() => fail(new Error(`No result within ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
  child.on("message", succeed).on("error", fail).on("exit", failOnExit);
  child.send(job.task);
}

/** A process and not a thread, because Node.js ends the whole process when a thread runs out of memory too quickly. */
function startWorker(): ChildProcess {
  const { SystemRoot } = process.env;
  const child = fork(fileURLToPath(new URL(WORKER_FILE, import.meta.url)), {
    execArgv: [`--max-old-space-size=${MAX_MEMORY_MB}`],
    // It reads files of strangers, so it does not get the server's secrets. Windows needs this one variable.
    env: SystemRoot ? { SystemRoot } : {},
    serialization: "advanced",
  });
  // It must not keep the server from ending. It ends by itself when the server does.
  child.unref();
  child.channel?.unref();
  // Also between two tasks, where an error without a listener would end the server.
  child.on("error", () => {});
  child.on("exit", () => {
    if (worker === child) worker = undefined;
  });
  return child;
}

/** Checks an uploaded source map and returns what to store of it. */
export async function readMap(bytes: Uint8Array): Promise<Uint8Array> {
  const invalid = (message: string) => new HttpError(400, "invalid_source_map", message);
  const result = await run({ type: "read", bytes }).catch((err: unknown) => {
    logger.warn({ err }, "Could not read a source map");
    throw invalid("The source map is too complex to read");
  });
  if ("content" in result) return result.content;
  if ("empty" in result) throw new HttpError(400, "empty_source_map", "The source map is empty");
  throw invalid("problem" in result ? result.problem : "The source map could not be read");
}

/** Finds the original positions of positions in a JavaScript file. Null for those that the map does not cover. */
export async function locate(content: Uint8Array, positions: Position[]): Promise<(Original | null)[]> {
  const result = await run({ type: "locate", content, positions });
  if ("originals" in result) return result.originals;
  throw new Error("A stored source map could not be read");
}
