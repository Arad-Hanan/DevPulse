import { createHash } from "node:crypto";

interface ErrorInfo {
  type: string;
  message: string;
  stackTrace?: string | undefined;
}

interface Frame {
  name: string;
  file: string;
}

const MAX_FRAMES = 5;
// Stacks come from strangers. Short lines keep every regular expression below cheap.
const MAX_LINE_LENGTH = 1_000;

const POSITION = /:\d+(?::\d+)?$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Identical for reports of the same bug, so that they share one issue. */
export function fingerprint({ type, message, stackTrace }: ErrorInfo): string {
  const frames = parseFrames(stackTrace ?? "");
  // Frames alone are not enough: bundled apps share one file, and names such as `onClick` say little about the bug.
  // Splitting one bug in two is a smaller mistake than hiding a new bug inside an old issue.
  const parts = [type, frames.map(({ name, file }) => [name, file]), normaliseMessage(message)];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function normaliseMessage(message: string): string {
  return message
    .replace(UUID, "*")
    .replace(/\b(?:0x)?[0-9a-f]{8,}\b/gi, "*")
    .replace(/\d+(?:[.,]\d+)*/g, "*");
}

export function parseFrames(stack: string): Frame[] {
  const lines = stack
    .split("\n")
    .filter((line) => line.length <= MAX_LINE_LENGTH)
    .map((line) => line.trim());
  const v8Frames = takeFrames(lines, parseV8Line);
  return v8Frames.length > 0 ? v8Frames : takeFrames(lines, parseGeckoLine);
}

function takeFrames(lines: string[], parseLine: (line: string) => Frame | null): Frame[] {
  const frames: Frame[] = [];
  for (const line of lines) {
    const frame = parseLine(line);
    if (frame) frames.push(frame);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

/** Chrome and Node: `at name (file:1:2)` or `at file:1:2`. */
function parseV8Line(line: string): Frame | null {
  if (!line.startsWith("at ")) return null;
  const call = line.slice(3).replace(/^async /, "");
  const nameEnd = call.indexOf(" (");
  if (nameEnd === -1 || !call.endsWith(")")) return toFrame("", call);

  const location = call.slice(nameEnd + 2, -1);
  // `eval at name (file:1:2), <anonymous>:1:1` - the inner part is the real file.
  const evalCaller = location.startsWith("eval at ") ? /\(([^()]*)\)/.exec(location)?.[1] : undefined;
  return toFrame(call.slice(0, nameEnd), evalCaller ?? location);
}

/** Firefox and Safari: `name@file:1:2`, or only `file:1:2` for a nameless function in Safari. */
function parseGeckoLine(line: string): Frame | null {
  const at = line.indexOf("@");
  // The first @ can also be part of the URL, as in /node_modules/@scope/.
  const hasName = at !== -1 && !line.slice(0, at).includes("://");
  if (!hasName && !line.includes("://")) return null;
  const location = line.slice(hasName ? at + 1 : 0).replace(/ line \d+ > .*$/, ":1");
  return toFrame(hasName ? line.slice(0, at) : "", location);
}

/** Null for lines that point at no file, and for Node's own code, which differs between Node versions. */
function toFrame(name: string, location: string): Frame | null {
  if (!POSITION.test(location) || location.startsWith("node:")) return null;
  return { name: name === "<anonymous>" ? "" : name, file: normaliseFile(location.replace(POSITION, "")) };
}

function normaliseFile(file: string): string {
  const segments = file
    .replace(/[?#].*$/, "")
    .replace(/^(?:blob:)?[a-z][a-z0-9+.-]{0,30}:\/\/[^/]*/i, "")
    .replaceAll("\\", "/")
    .replace(UUID, "*")
    .split("/");
  const fileName = segments.pop() ?? "";
  return [...segments.map((segment) => (isHexHash(segment) ? "*" : segment)), withoutBuildHash(fileName)].join("/");
}

/** `main.3f2a1b9c.js` and `index-DkX9_a2b.js` become `main.*.js` and `index-*.js`. */
function withoutBuildHash(fileName: string): string {
  return fileName
    .split(".")
    .map((part, index) => {
      if (isHexHash(part) || (index > 0 && isBundlerHash(part))) return "*";
      // Vite hashes can contain a dash themselves, so look at a fixed length first.
      if (part.at(-9) === "-" && isBundlerHash(part.slice(-8))) return `${part.slice(0, -8)}*`;
      const dash = part.lastIndexOf("-");
      return isHexHash(part.slice(dash + 1)) ? `${part.slice(0, dash + 1)}*` : part;
    })
    .join(".");
}

const isHexHash = (text: string) => /^[0-9a-f]{8,}$/i.test(text) && /\d/.test(text);

/** Vite, Rollup and esbuild use 8 characters. Ordinary words such as `settings` or `app-main` are not hashes. */
const isBundlerHash = (text: string) =>
  /^[\w-]{8}$/.test(text) && !text.split(/[-_]/).every((word) => /^[A-Za-z]?[a-z]*\d*$/.test(word));
