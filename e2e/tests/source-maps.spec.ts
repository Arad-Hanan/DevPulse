import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { build, preview, type PreviewServer } from "vite";
import { API_URL, BUILT_DEMO_PORT } from "../environment.js";

const root = "../examples/demo-app";
const folder = ".dist-demo";
const outDir = `../../e2e/${folder}`;

let app: PreviewServer | undefined;
test.afterEach(() => app?.close());

test("an error of a minified app shows its original file and line", async ({ page, context }) => {
  await page.goto("/register");
  await page.getByLabel("Email").fill(`maps-${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("New project name").fill("Demo shop");
  await page.getByRole("button", { name: "Create project" }).click();
  const apiKey = /dp_[\w-]+/.exec(await page.locator("pre").innerText())![0];

  process.env.VITE_DEVPULSE_API_KEY = apiKey;
  process.env.VITE_DEVPULSE_ENDPOINT = API_URL;
  await build({ root, build: { outDir, emptyOutDir: true, sourcemap: "hidden" }, logLevel: "error" });
  app = await preview({ root, build: { outDir }, preview: { port: BUILT_DEMO_PORT, strictPort: true }, logLevel: "error" });
  const demo = await context.newPage();
  await demo.goto(`http://localhost:${BUILT_DEMO_PORT}/`);
  await demo.locator('button[data-case="variable"]').click();

  await page.getByRole("link", { name: /Order \d+ was not found/ }).click();
  const issueUrl = page.url();
  await expect(page.getByText("release “demo-1.0” has no source maps")).toBeVisible();
  const stack = page.locator("pre").first();
  await expect(stack).toContainText(/assets\/index-[\w-]+\.js:\d+:\d+/);

  await page.getByRole("link", { name: "Set up source maps" }).click();
  await page.getByRole("button", { name: "Create upload token" }).click();
  const token = await page.getByText(/^dpu_/).innerText();
  const output = execFileSync(
    process.execPath,
    ["../packages/sdk/dist/upload.js", folder, "--release", "demo-1.0", "--endpoint", API_URL, "--delete"],
    { env: { ...process.env, DEVPULSE_UPLOAD_TOKEN: token }, encoding: "utf8" },
  );
  expect(output).toContain("1 of 1 source maps uploaded");
  expect(readdirSync(`${folder}/assets`).filter((file) => file.endsWith(".map"))).toEqual([]);

  await page.goto(issueUrl);
  await expect(stack).toContainText(/src\/main\.ts:26:\d+/);
  await page.getByRole("button", { name: "As reported" }).click();
  await expect(stack).toContainText(/assets\/index-/);
});
