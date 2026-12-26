import { defineConfig } from "@playwright/test";
import { API_URL, backendEnv, DASHBOARD_URL } from "./environment.js";

export default defineConfig({
  testDir: "tests",
  globalSetup: "./start-worker.ts",
  timeout: 45_000,
  use: { actionTimeout: 8_000, baseURL: DASHBOARD_URL, trace: "retain-on-failure" },
  webServer: [
    {
      command: "npx prisma migrate deploy && node --import tsx src/server.ts",
      cwd: "../backend",
      env: backendEnv,
      url: `${API_URL}/health`,
      reuseExistingServer: false,
    },
    {
      command: "npx vite --port 5183",
      cwd: "../frontend",
      env: { API_URL },
      url: DASHBOARD_URL,
      reuseExistingServer: false,
    },
  ],
});
