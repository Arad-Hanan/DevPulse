import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { API_URL, DEMO_PORT } from "../environment.js";

let demo: ViteDevServer | undefined;
test.afterEach(() => demo?.close());

/** Vite reads the key when it starts, and the key exists only once the project does. */
async function openDemoApp(page: Page, apiKey: string) {
  process.env.VITE_DEVPULSE_API_KEY = apiKey;
  process.env.VITE_DEVPULSE_ENDPOINT = API_URL;
  demo = await createServer({ root: "../examples/demo-app", cacheDir: "../../e2e/.vite", server: { port: DEMO_PORT, strictPort: true }, logLevel: "error" });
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
  const apiKey = /dp_[\w-]+/.exec(await page.locator("pre").innerText())![0];

  const app = await context.newPage();
  await openDemoApp(app, apiKey);
  const variableError = app.locator('button[data-case="variable"]');
  const issue = page.getByRole("row", { name: /Order \d+ was not found/ });

  await variableError.click();
  await expect(issue).toHaveCount(1);

  // A different order number is still the same bug.
  await variableError.click();
  await expect(issue.getByRole("cell", { name: "2", exact: true })).toBeVisible();
  await expect(issue).toHaveCount(1);

  const search = page.getByLabel("Search issues by title");
  await search.fill("nothing like this");
  await expect(page.getByText("No unresolved issues match")).toBeVisible();
  await search.fill("NOT FOUND");
  await expect(issue).toHaveCount(1);

  await issue.getByRole("link").click();
  await expect(page.getByText("2 in the last 24 hours")).toBeVisible();
  await expect(page.locator("pre").first()).toContainText("main.ts");
  await expect(page.getByText(`http://localhost:${DEMO_PORT}/`, { exact: true })).toBeVisible();
  await expect(page.getByText("secret")).toHaveCount(0);
  await expect(page.getByRole("listitem")).toHaveCount(2);

  // A new event appears in the list without replacing the one being read.
  const reading = page.getByRole("heading", { name: /^Occurrence at/ });
  const before = await reading.innerText();
  await variableError.click();
  await expect(page.getByRole("listitem")).toHaveCount(3);
  await expect(reading).toHaveText(before);

  await page.getByRole("button", { name: "Resolve" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.getByRole("link", { name: "Issues" }).click();
  await expect(page.getByText("No unresolved issues.")).toBeVisible();

  await variableError.click();
  await expect(issue.getByRole("cell", { name: "4", exact: true })).toBeVisible();

  await page.getByLabel("Filter issues by environment").selectOption("development");
  await expect(page).toHaveURL(/environment=development/);
  await expect(issue).toHaveCount(1);
  await page.goto(page.url().replace("development", "production"));
  await expect(page.getByText("No unresolved issues in “production”.")).toBeVisible();
});
