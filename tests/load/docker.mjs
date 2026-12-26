// Runs commands in the load test's own containers. Everything goes through `compose`, which names the project.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT = "devpulse-loadtest";
const here = dirname(fileURLToPath(import.meta.url));
const deploy = join(here, "../../deploy");
export const ENV_FILE = join(here, ".env");
const STATE_FILE = join(here, ".state.json");

function run(args, { input, show = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["pipe", show ? "inherit" : "pipe", show ? "inherit" : "pipe"] });
    const out = [];
    const err = [];
    child.stdout?.on("data", (chunk) => out.push(chunk));
    child.stderr?.on("data", (chunk) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString());
      else reject(new Error(`docker ${args.slice(0, 12).join(" ")} ended with ${code}: ${Buffer.concat(err).toString().slice(-2_000)}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export const docker = run;

export function compose(args, options) {
  const files = ["-f", join(deploy, "compose.yml"), "-f", join(here, "compose.yml")];
  return run(["compose", "-p", PROJECT, "--env-file", ENV_FILE, ...files, ...args], options);
}

export const inContainer = (service, command, input, env = {}) =>
  compose(
    ["exec", "-T", ...Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]), service, ...command],
    { input },
  );

/** Runs SQL and returns the rows as arrays of text. */
export async function sql(text, variables = {}) {
  const flags = Object.entries(variables).flatMap(([name, value]) => ["-v", `${name}=${value}`]);
  const command = ["psql", "-U", "devpulse", "-d", "devpulse", "-qAt", "-F", "\t", "-v", "ON_ERROR_STOP=1", ...flags];
  const out = await inContainer("postgres", command, text);
  return out.split("\n").filter(Boolean).map((line) => line.split("\t"));
}

/** Events that are in Redis and not saved yet. */
export async function queueLength() {
  const commands = "LLEN bull:events:wait\nLLEN bull:events:active\nZCARD bull:events:delayed\n";
  const out = await inContainer("redis", ["redis-cli"], commands);
  return out.trim().split("\n").reduce((sum, line) => sum + Number(line), 0);
}

/** Sends a job to generator.mjs and returns its answer. */
export async function generate(job) {
  return JSON.parse(await inContainer("generator", ["node", "/load/generator.mjs"], JSON.stringify(job)));
}

/** Samples CPU and memory about once a second until `stop` is called. */
export async function watchContainers() {
  const ids = (await compose(["ps", "-q", "web", "api", "worker", "postgres", "redis", "generator"])).trim().split("\n");
  const child = spawn("docker", ["stats", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}", ...ids]);
  const samples = {};
  let rest = "";
  child.stdout.on("data", (chunk) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const match = /devpulse-loadtest-(\w+)-(\d+)\t([\d.]+)%\t([\d.]+)([KMG]?i?B)/.exec(line);
      if (!match) continue;
      const [, service, number, cpu, memory, unit] = match;
      const mb = Number(memory) * ({ KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit] ?? 0);
      const name = number === "1" ? service : `${service}-${number}`;
      (samples[name] ??= []).push({ cpu: Number(cpu) / 100, mb });
    }
  });
  return {
    /** Average and highest number of CPUs, and highest memory in MiB. */
    stop() {
      child.kill();
      return Object.fromEntries(
        Object.entries(samples).map(([name, list]) => {
          const cpus = list.map(({ cpu }) => cpu);
          const average = cpus.reduce((sum, cpu) => sum + cpu, 0) / cpus.length;
          return [name, { cpu: round(average, 2), maxCpu: round(Math.max(...cpus), 2), maxMb: Math.round(Math.max(...list.map(({ mb }) => mb))) }];
        }),
      );
    },
  };
}

export const round = (value, digits = 0) => Number(value.toFixed(digits));

export const loadState = () => {
  if (!existsSync(STATE_FILE)) throw new Error("No running stack. Start one with: npm run load:up");
  return JSON.parse(readFileSync(STATE_FILE, "utf8"));
};
export const saveState = (state) => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

/** Prints a result and keeps it in results/, which is not committed. */
export function report(name, result) {
  const { size } = loadState();
  const folder = join(here, "results");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${new Date().toISOString().replace(/[:.]/g, "-")}-${size}-${name}.json`);
  writeFileSync(file, JSON.stringify({ name, size, ...result }, null, 2));
  console.log(`Saved ${file}`);
}
