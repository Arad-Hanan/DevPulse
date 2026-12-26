import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { API_URL, DEMO_PORT } from "../environment.js";

let demo: ViteDevServer | undefined;
test.afterEach(() => demo?.close());

/** Vite reads the key when it starts, and the key exists only once the project does. */
async function openDemoApp(page: Page, apiKey: string) {
  process.env.VITE_DEVPULSE_API_KEY = apiKey;
  process.env.VITE_DEVPULSE_ENDPOINT = API_URL;
  demo = await createServer({ root: "../examples/demo-app", server: { port: DEMO_PORT, strictPort: true }, logLevel: "error" });
  await demo.listen();
  await page.goto(`http://localhost:${DEMO_PORT}/?token=secret`);
}

test("an error travels from the demo app to the dashboard, gets resolved, and returns", async ({ page, context }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Create one" }).click();
  await expect(page.getByRole("heading", { name: "Create an account" })).toBeVisible();
  await page.getByLabel("Email").fill(`e2e-${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Create account" }).click();

  await page.getByLabel("New project name").fill("Demo shop");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Demo shop" })).toBeVisible();
  await expect(page.getByText("No unresolved issues.")).toBeVisible();
  await page.getByText("Connect an app", { exact: true }).click();
  const apiKey = /dp_[\w-]+/.exec(await page.locator("pre").innerText())![0];

  const app = await context.newPage();
  await openDemoApp(app, apiKey);
  const variableError = app.locator('button[data-case="variable"]');
  const issue = page.getByRole("row", { name: /Order \d+ was not found/ });
  const refresh = page.getByRole("button", { name: "Refresh" });

  await variableError.click();
  await expect(async () => {
    await refresh.click();
    await expect(issue).toHaveCount(1, { timeout: 500 });
  }).toPass();

  // A different order number is still the same bug.
  await variableError.click();
  await expect(async () => {
    await refresh.click();
    await expect(issue.getByRole("cell", { name: "2", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(issue).toHaveCount(1);

  await issue.getByRole("link").click();
  await expect(page.locator("pre").first()).toContainText("main.ts");
  await expect(page.getByText(`http://localhost:${DEMO_PORT}/`, { exact: true })).toBeVisible();
  await expect(page.getByText("secret")).toHaveCount(0);
  await expect(page.getByRole("listitem")).toHaveCount(2);

  await page.getByRole("button", { name: "Resolve" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.getByRole("link", { name: "Issues" }).click();
  await expect(page.getByText("No unresolved issues.")).toBeVisible();

  await variableError.click();
  await expect(async () => {
    await refresh.click();
    await expect(issue.getByRole("cell", { name: "3", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass();
});
