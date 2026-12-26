#!/usr/bin/env node
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { gzip } from "node:zlib";

const USAGE = `Usage: devpulse-upload <build folder> --release <release> --endpoint <DevPulse address> [--delete]

Uploads the source maps (.js.map, .mjs.map and .cjs.map) of a build to DevPulse.
The upload token is read from the environment variable DEVPULSE_UPLOAD_TOKEN.

  --release   The same value that the app passes to init
  --endpoint  Address of the DevPulse server, such as https://devpulse.example.com
  --delete    Deletes the source maps from the build folder once all of them are uploaded`;

const MAX_BYTES = 30 * 1024 * 1024;
const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 120_000;
const MAX_WAIT_MS = 90_000;

interface Options {
  folder: string;
  release: string;
  endpoint: string;
  deleteMaps: boolean;
  token: string;
}

/** A failure that is explained to the user. After one that is `final`, the other files would fail as well. */
class UploadError extends Error {
  constructor(
    message: string,
    readonly final = false,
  ) {
    super(message);
  }
}

function readOptions(): Options {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { release: { type: "string" }, endpoint: { type: "string" }, delete: { type: "boolean" } },
    });
  } catch {
    // The original message is not shown, because it could repeat a token that was passed as an argument.
    throw new UploadError(`There is an unknown or incomplete option.\n\n${USAGE}`);
  }
  const [folder, ...others] = parsed.positionals;
  const release = parsed.values.release?.trim();
  const endpoint = parsed.values.endpoint?.trim();
  if (!folder || others.length > 0) throw new UploadError(`Name one build folder.\n\n${USAGE}`);
  if (!release) throw new UploadError(`The release is missing.\n\n${USAGE}`);
  if (!endpoint || !/^https?:\/\//i.test(endpoint) || !URL.canParse(endpoint)) {
    throw new UploadError(`The endpoint is missing or is not an address that starts with https://.\n\n${USAGE}`);
  }

  const token = process.env.DEVPULSE_UPLOAD_TOKEN?.trim();
  if (!token) {
    throw new UploadError("The environment variable DEVPULSE_UPLOAD_TOKEN is not set. Create a token in the project's settings.");
  }
  if (!/^[\w-]+$/.test(token)) throw new UploadError("DEVPULSE_UPLOAD_TOKEN does not hold an upload token.");
  return { folder, release, endpoint, deleteMaps: parsed.values.delete ?? false, token };
}

async function findMaps(folder: string): Promise<string[]> {
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new UploadError(`There is no folder "${folder}".`);
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.[cm]?js\.map$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !relative(folder, path).split(sep).includes("node_modules"))
    .sort();
}

/** Returns false for an empty map, which a build tool writes for a file without code of its own. */
async function upload(path: string, file: string, { endpoint, release, token }: Options): Promise<boolean> {
  const content = await readFile(path);
  if (content.length > MAX_BYTES) throw new UploadError("The source map is larger than the limit of 30 MB");
  const body = await promisify(gzip)(content);
  const url = `${endpoint.replace(/\/+$/, "")}/api/source-maps?${new URLSearchParams({ release, file })}`;

  for (let attempt = 1; ; attempt++) {
    let problem: string;
    let waitMs = 1_000 * 2 ** (attempt - 1);
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-encoding": "gzip" },
        body,
        // Following one could hand the token to another server.
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 204) return true;

      const { code, message } = await readError(response);
      if (code === "empty_source_map") return false;
      if (response.status >= 300 && response.status < 400) {
        throw new UploadError("The endpoint redirects. Use the address that it redirects to.", true);
      }
      problem = `${message ?? "The endpoint does not answer like a DevPulse server"} (${response.status})`;
      if (response.status !== 429 && response.status < 500) {
        throw new UploadError(problem, message === undefined || response.status === 401 || code === "source_maps_full");
      }
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter && Number(retryAfter) >= 0) waitMs = Math.min(Number(retryAfter) * 1_000, MAX_WAIT_MS);
    } catch (error) {
      if (error instanceof UploadError) throw error;
      problem = "Could not reach the server";
    }
    if (attempt === MAX_ATTEMPTS) throw new UploadError(problem);
    await sleep(waitMs);
  }
}

async function readError(response: Response): Promise<{ code?: string; message?: string }> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  return body?.error ?? {};
}

async function main(): Promise<void> {
  const options = readOptions();
  const paths = await findMaps(options.folder);
  if (paths.length === 0) {
    throw new UploadError(`There are no source maps in "${options.folder}". Turn them on in your build tool.`);
  }

  let failed = 0;
  let uploaded = 0;
  for (const path of paths) {
    const file = relative(options.folder, path).split(sep).join("/").replace(/\.map$/, "");
    try {
      const saved = await upload(path, file, options);
      if (saved) uploaded += 1;
      console.log(saved ? `Uploaded  ${file}` : `Skipped   ${file}: its source map is empty`);
    } catch (error) {
      failed += 1;
      console.error(`Failed    ${file}: ${error instanceof UploadError ? error.message : "The file could not be read"}`);
      if (error instanceof UploadError && error.final) break;
    }
  }
  console.log(`${uploaded} of ${paths.length} source maps uploaded for release ${options.release}.`);
  if (failed > 0) throw new UploadError("The upload is not complete. It is safe to run the command again.");
  if (!options.deleteMaps) return;
  await Promise.all(paths.map((path) => rm(path)));
  console.log("The source maps were deleted from the build folder.");
}

main().catch((error: unknown) => {
  console.error(error instanceof UploadError ? error.message : `The upload failed: ${String(error)}`);
  process.exitCode = 1;
});
