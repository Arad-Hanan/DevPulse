import { spawn } from "node:child_process";
import { backendEnv } from "./environment.js";

/** Runs after the web servers are up, so the database is already migrated. */
export default function startWorker() {
  const worker = spawn(process.execPath, ["--import", "tsx", "src/worker.ts"], {
    cwd: "../backend",
    env: { ...process.env, ...backendEnv },
    stdio: ["ignore", "ignore", "inherit"],
  });
  return () => {
    worker.kill();
  };
}
