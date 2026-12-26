import type { EventStack } from "@devpulse/shared";
import { z } from "zod";
import { HttpError, notFound } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { locate } from "./map-process.js";
import { filePath, looksMinified, parseFrame, type Frame } from "./stack.js";

// Stacks come from strangers, and each file can take a large map to read.
const MAX_FRAMES = 200;
const MAX_FILES = 10;
const MAX_SEGMENTS = 30;

/** The latest translation of each user who has one in progress. */
const running = new Map<string, Promise<unknown>>();

/** The stack trace of an event with the original files, lines and functions. */
export async function translateEvent(ownerId: string, issueId: unknown, eventId: unknown): Promise<EventStack> {
  // One at a time for each user, so that nobody can keep the process that all users share for themselves.
  const previous = running.get(ownerId);
  const current = (async () => {
    await previous?.catch(() => {});
    return translate(ownerId, issueId, eventId);
  })();
  running.set(ownerId, current);
  try {
    return await current;
  } finally {
    if (running.get(ownerId) === current) running.delete(ownerId);
  }
}

async function translate(ownerId: string, issueId: unknown, eventId: unknown): Promise<EventStack> {
  const ids = z.object({ id: z.uuid(), issueId: z.uuid() }).safeParse({ id: eventId, issueId });
  const event = ids.success
    ? await prisma.event.findFirst({
        where: { ...ids.data, issue: { project: { ownerId } } },
        select: { stackTrace: true, release: true, issue: { select: { projectId: true } } },
      })
    : null;
  if (!event) throw notFound("Event");

  const lines = (event.stackTrace ?? "").split("\n");
  const frames = new Map<number, Frame>();
  for (const [index, line] of lines.entries()) {
    const frame = frames.size < MAX_FRAMES ? parseFrame(line) : null;
    if (frame) frames.set(index, frame);
  }
  const paths = [...new Set(Array.from(frames.values(), ({ file }) => filePath(file)))].slice(0, MAX_FILES);
  const minified = Array.from(frames.values()).some(looksMinified);
  const untranslated = (reason: NonNullable<EventStack["reason"]>, file: string | null = null): EventStack => ({
    stackTrace: null,
    reason,
    minified,
    file,
  });

  if (frames.size === 0) return untranslated("no_frames");
  if (!event.release) return untranslated("no_release");
  const release = { projectId: event.issue.projectId, release: event.release };
  const maps = await findMaps(release, paths);
  if (maps.size === 0) {
    const hasMaps = await prisma.sourceMap.findFirst({ where: release, select: { id: true } });
    return untranslated(hasMaps ? "no_match" : "no_maps", paths[0]);
  }

  let translated = false;
  for (const [path, id] of maps) {
    const ofFile = [...frames].filter(([, frame]) => filePath(frame.file) === path);
    // One after the other, so that only one map at a time is in memory.
    const map = await prisma.sourceMap.findUnique({ where: { id }, select: { content: true } });
    if (!map) continue;
    const positions = ofFile.map(([, { line, column }]) => ({ line, column }));
    const originals = await locate(map.content, positions).catch((err: unknown) => {
      const error = new HttpError(503, "unavailable", "The original stack trace could not be loaded. Try again later.");
      error.cause = err;
      throw error;
    });
    for (const [n, [index, frame]] of ofFile.entries()) {
      const original = originals[n];
      if (!original) continue;
      const name = chooseName(frame.functionName, original.functionName);
      lines[index] = frame.write(name, `${original.source}:${original.line}:${original.column}`);
      translated = true;
    }
  }
  return translated
    ? { stackTrace: lines.join("\n"), reason: null, minified, file: null }
    : untranslated("no_position", maps.keys().next().value);
}

/** Finds the map of each path. The longest uploaded name wins that equals the end of the path, in whole segments. */
async function findMaps(release: { projectId: string; release: string }, paths: string[]): Promise<Map<string, string>> {
  const names = new Map(paths.map((path) => [path, endings(path)]));
  const rows = await prisma.sourceMap.findMany({
    where: { ...release, file: { in: [...names.values()].flat() } },
    select: { id: true, file: true },
  });
  const ids = new Map(rows.map(({ id, file }) => [file, id]));
  const found = new Map<string, string>();
  for (const [path, candidates] of names) {
    const name = candidates.find((candidate) => ids.has(candidate));
    if (name !== undefined) found.set(path, ids.get(name)!);
  }
  return found;
}

/** `/a/b.js` has the endings `a/b.js` and `b.js`. The longest comes first. */
function endings(path: string): string[] {
  // PostgreSQL rejects NUL characters, which an encoded URL can hide.
  const segments = path.replaceAll("\0", "").split("/").filter(Boolean).slice(-MAX_SEGMENTS);
  return segments.map((_, index) => segments.slice(index).join("/"));
}

/** The original name, or the reported one when it is unknown. */
function chooseName(reported: string, original: string | null | undefined): string {
  if (original) return original;
  if (original === undefined || !reported || reported.includes("<anonymous>")) return reported;
  return "<anonymous>";
}
