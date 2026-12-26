// Starts, fills and removes the containers of the load tests. See README.md.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compose, docker, ENV_FILE, generate, loadState, saveState, sql } from "./docker.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** All containers of one size share the same CPUs, as they would on one server. */
const SIZES = {
  small: {
    LOAD_STACK_CPUS: "0,1",
    LOAD_WEB_MEMORY: "128m",
    LOAD_API_MEMORY: "1536m",
    LOAD_WORKER_MEMORY: "512m",
    LOAD_POSTGRES_MEMORY: "1024m",
    LOAD_REDIS_MEMORY: "512m",
  },
  large: {
    LOAD_STACK_CPUS: "0-7",
    LOAD_WEB_MEMORY: "256m",
    LOAD_API_MEMORY: "1536m",
    LOAD_WORKER_MEMORY: "1024m",
    LOAD_POSTGRES_MEMORY: "3072m",
    LOAD_REDIS_MEMORY: "1024m",
  },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    size: { type: "string", default: "small" },
    workers: { type: "string", default: "1" },
    apis: { type: "string", default: "1" },
    fsync: { type: "string", default: "always" },
    "retention-days": { type: "string", default: "30" },
    issues: { type: "string", default: "100000" },
    events: { type: "string", default: "2000000" },
  },
});

function writeSettings() {
  const old = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  // PostgreSQL keeps the password of its first start.
  const password = (name) => new RegExp(`^${name}=(\\w+)$`, "m").exec(old)?.[1] ?? randomBytes(32).toString("hex");
  const settings = {
    POSTGRES_PASSWORD: password("POSTGRES_PASSWORD"),
    REDIS_PASSWORD: password("REDIS_PASSWORD"),
    DASHBOARD_URL: "http://localhost:8091",
    WEB_PORT: "8091",
    // The generator has a private address, so Caddy believes the visitor addresses that it makes up.
    TRUSTED_PROXIES: "private_ranges",
    INGEST_DAILY_MB: "1000000",
    EVENT_RETENTION_DAYS: values["retention-days"],
    LOAD_REDIS_FSYNC: values.fsync,
    LOAD_GENERATOR_CPUS: "8,9",
    ...SIZES[values.size],
  };
  writeFileSync(ENV_FILE, Object.entries(settings).map(([name, value]) => `${name}=${value}\n`).join(""));
}

async function up() {
  if (!SIZES[values.size]) throw new Error("--size is small or large");
  writeSettings();
  const scale = ["--scale", `worker=${values.workers}`, "--scale", `api=${values.apis}`];
  await compose(["up", "-d", "--build", "--wait", ...scale, "web", "api", "worker", "generator"], { show: true });
  // Caddy looks up the addresses of the API only now and then, and must see all of them.
  await compose(["restart", "web"]);
  const [[projects]] = await sql(`SELECT count(*) FROM "Project"`);
  const accounts = Number(projects) > 0 ? loadState().accounts : await generate({ mode: "accounts", accounts: 20, projects: 20 });
  saveState({ ...values, accounts, bigProjectId: Number(projects) > 0 ? loadState().bigProjectId : undefined });
  console.log(`Ready at http://localhost:8091, size ${values.size}, ${values.workers} worker(s), ${values.apis} API process(es)`);
}

async function seed() {
  const state = loadState();
  const [big, other] = state.accounts[0].projects;
  const text = readFileSync(join(here, "seed.sql"), "utf8");
  const startedAt = performance.now();
  await sql(text, { project: big.id, issues: values.issues, events: values.events });
  await sql(text, { project: other.id, issues: 10_000, events: 200_000 });
  await sql(`VACUUM ANALYZE "Issue"; VACUUM ANALYZE "Event"; CHECKPOINT`);
  saveState({ ...state, bigProjectId: big.id });
  console.log(`Seeded in ${Math.round((performance.now() - startedAt) / 1_000)}s`);
  for (const row of await sql(`SELECT relname, n_live_tup, pg_size_pretty(pg_total_relation_size(relid)), pg_size_pretty(pg_indexes_size(relid))
    FROM pg_stat_user_tables WHERE relname IN ('Issue', 'Event')`)) console.log(`${row[0]}: ${row[1]} rows, ${row[2]}, of which indexes ${row[3]}`);
}

async function down() {
  await compose(["down", "--volumes", "--remove-orphans"], { show: true });
  for (const name of ["app", "web", "migrate"]) await docker(["image", "rm", `devpulse-loadtest-${name}`]).catch(() => {});
  for (const file of [ENV_FILE, join(here, ".state.json")]) rmSync(file, { force: true });
}

const commands = { up, seed, down };
const command = commands[positionals[0]];
if (!command) throw new Error(`Usage: node tests/load/stack.mjs ${Object.keys(commands).join("|")}`);
await command();
