import { parentPort } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import { decodedMappings, encodedMappings, FlattenMap, TraceMap, traceSegment } from "@jridgewell/trace-mapping";
import { findFunctions, functionAt, type FunctionLines } from "./functions.ts";

/**
 * Runs in a thread of its own, because a large map takes several hundred milliseconds and a hostile one may take all
 * the memory it can get. Node.js loads this file directly, also as TypeScript, so its imports need real file names.
 */

export type MapTask =
  | { type: "read"; bytes: Uint8Array }
  /** Positions as in a stack trace, where lines and columns count from 1. */
  | { type: "locate"; content: Uint8Array; positions: Position[] };

export interface Position {
  line: number;
  column: number;
}

export interface Original extends Position {
  source: string;
  /** Null for a function without a name, and undefined when unknown. */
  functionName: string | null | undefined;
}

export type MapResult = { content: Uint8Array } | { empty: true } | { originals: (Original | null)[] } | { problem: string };

/** What is stored of a source map. The source code itself is not. */
interface StoredMap {
  sources: string[];
  mappings: string;
  /** The functions of each source, as far as the map included its code. */
  functions: FunctionLines[][];
}

interface PlainMap {
  version: 3;
  names: string[];
  sources: (string | null)[];
  sourcesContent: (string | null)[];
  sourceRoot: string | undefined;
  mappings: string;
}

/** About three times as many as in a map of 25 MB. They take up some 500 MB of memory. */
const MAX_SEGMENTS = 4_000_000;
const MAX_LINES = 1_000_000;
/** Ten times as many as in a map of 25 MB. */
const MAX_FUNCTIONS = 300_000;
const MAX_SOURCE_LENGTH = 300;

class Problem extends Error {}

function check(condition: unknown, problem: string): asserts condition {
  if (!condition) throw new Problem(problem);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isTextList = (value: unknown): value is (string | null)[] =>
  Array.isArray(value) && value.every((item) => item === null || typeof item === "string");

function toPlainMap(map: unknown): PlainMap {
  check(isObject(map) && map.version === 3, "This is not a source map of version 3");
  const { sources, sourcesContent, sourceRoot, mappings } = map;
  check(typeof mappings === "string" && /^[\w+/,;-]*$/.test(mappings), "The source map has no valid mappings");
  check(isTextList(sources), "The source map has no valid list of sources");
  const contents = isTextList(sourcesContent) ? sourcesContent : [];
  return {
    version: 3,
    names: [],
    sources,
    sourcesContent: sources.map((_, index) => contents[index] ?? null),
    sourceRoot: typeof sourceRoot === "string" ? sourceRoot : undefined,
    mappings,
  };
}

function toSection(section: unknown, previous: unknown) {
  check(isObject(section) && isObject(section.offset), "The source map has an invalid section");
  const { line, column } = section.offset;
  const isPosition = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
  check(isPosition(line) && isPosition(column) && line <= MAX_LINES, "The source map has a section with an invalid position");
  const before = previous as { offset: Position } | undefined;
  const inOrder = !before || line > before.offset.line || (line === before.offset.line && column >= before.offset.column);
  check(inOrder, "The sections of the source map are not in order");
  return { offset: { line, column }, map: toPlainMap(section.map) };
}

function countSegments({ mappings }: PlainMap): number {
  let count = 1;
  for (let index = 0; index < mappings.length; index++) {
    const char = mappings.charCodeAt(index);
    if (char === 44 || char === 59) count++;
  }
  return count;
}

function read(bytes: Uint8Array): MapResult {
  let map: unknown;
  try {
    map = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Problem("This is not a source map, because it is not valid JSON");
  }
  let sections;
  if (isObject(map) && Array.isArray(map.sections)) {
    check(map.version === 3, "This is not a source map of version 3");
    const all = map.sections;
    sections = all.map((section, index) => toSection(section, all[index - 1]));
  }
  const parts = sections ? sections.map((section) => section.map) : [toPlainMap(map)];
  const segments = parts.reduce((sum, part) => sum + countSegments(part), 0);
  check(segments <= MAX_SEGMENTS, "The source map has too many mappings");

  const traced = sections ? new FlattenMap({ version: 3, sections }) : new TraceMap(parts[0]!);
  const sources = traced.resolvedSources;
  const usable = decodedMappings(traced).some((line) => line.some((segment) => segment.length > 1 && sources[segment[1]!]));
  if (!usable) return { empty: true };

  const functions = traced.sourcesContent!.map((code) => (code ? findFunctions(code) : []));
  const functionCount = functions.reduce((sum, list) => sum + list.length, 0);
  const stored: StoredMap = {
    sources: sources.map(displayName),
    mappings: encodedMappings(traced),
    // Without them, stack traces keep the reported names.
    functions: functionCount <= MAX_FUNCTIONS ? functions : [],
  };
  return { content: gzipSync(JSON.stringify(stored)) };
}

/** `../../src/main.ts` and `webpack://shop/./src/main.ts` become `src/main.ts`. */
function displayName(source: string): string {
  return source
    .slice(0, 2_000)
    .replace(/[?#].*$/, "")
    .replace(/^webpack:\/\/[^/]*\//, "")
    .replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, "")
    .replace(/^(?:\.{1,2}\/)+/, "")
    .replace(/\p{Cc}/gu, " ")
    .slice(0, MAX_SOURCE_LENGTH);
}

function locate(content: Uint8Array, positions: Position[]): MapResult {
  const { sources, mappings, functions } = JSON.parse(gunzipSync(content).toString()) as StoredMap;
  const map = new TraceMap({ version: 3, names: [], sources, mappings });
  const originals = positions.map(({ line, column }) => {
    // Lines and columns of a source map count from 0.
    const segment = line > 0 && column > 0 ? traceSegment(map, line - 1, column - 1) : null;
    if (!segment || segment.length === 1) return null;
    const [, sourceIndex, sourceLine, sourceColumn] = segment;
    const source = sources[sourceIndex];
    if (!source || sourceLine < 0 || sourceColumn < 0) return null;
    const functionName = functionAt(functions[sourceIndex] ?? [], sourceLine);
    return { source, line: sourceLine + 1, column: sourceColumn + 1, functionName };
  });
  return { originals };
}

parentPort!.on("message", (task: MapTask) => {
  let result: MapResult;
  try {
    result = task.type === "read" ? read(task.bytes) : locate(task.content, task.positions);
  } catch (err) {
    // Anything else ends the thread and is reported there.
    if (!(err instanceof Problem)) throw err;
    result = { problem: err.message };
  }
  parentPort!.postMessage(result);
});
