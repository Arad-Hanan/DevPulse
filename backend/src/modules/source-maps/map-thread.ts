import { Worker } from "node:worker_threads";
import { HttpError } from "../../lib/http-error.js";
import { logger } from "../../lib/logger.js";
import type { MapResult, MapTask, Original, Position } from "./map-worker.js";

const TIMEOUT_MS = 10_000;
const MAX_MEMORY_MB = 1_024;
const WORKER_FILE = import.meta.url.endsWith(".ts") ? "./map-worker.ts" : "./map-worker.js";

interface Job {
  task: MapTask;
  resolve: (result: MapResult) => void;
  reject: (err: unknown) => void;
}

// Someone is waiting for a stack trace, but not for an upload, so stack traces come first.
const waiting = { locate: [] as Job[], read: [] as Job[] };
let busy = false;
let worker: Worker | undefined;

function run(task: MapTask): Promise<MapResult> {
  return new Promise((resolve, reject) => {
    waiting[task.type].push({ task, resolve, reject });
    startNext();
  });
}

/** One task at a time, so that a map that breaks the thread takes no other task with it. */
function startNext(): void {
  if (busy) return;
  const job = waiting.locate.shift() ?? waiting.read.shift();
  if (!job) return;
  busy = true;
  const thread = (worker ??= startWorker());

  const finish = () => {
    clearTimeout(timer);
    thread.off("message", succeed).off("error", fail).off("exit", fail);
    busy = false;
    startNext();
  };
  const succeed = (result: MapResult) => {
    job.resolve(result);
    finish();
  };
  const fail = (reason: unknown) => {
    job.reject(reason instanceof Error ? reason : new Error(`The thread ended with code ${String(reason)}`));
    worker = undefined;
    void thread.terminate();
    finish();
  };
  const timer = setTimeout(() => fail(new Error(`No result within ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
  thread.on("message", succeed).on("error", fail).on("exit", fail);
  thread.postMessage(job.task);
}

function startWorker(): Worker {
  const thread = new Worker(new URL(WORKER_FILE, import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB },
  });
  // It must not keep the server from ending.
  thread.unref();
  // Also between two tasks, where an error without a listener would end the server.
  thread.on("error", () => {});
  thread.on("exit", () => {
    if (worker === thread) worker = undefined;
  });
  return thread;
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
