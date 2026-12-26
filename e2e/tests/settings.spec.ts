import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { API_URL } from "../environment.js";

let receiver: Server;
const received: { reason: string; test: boolean; issue: { title: string } }[] = [];
test.beforeAll(async () => {
  receiver = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push(JSON.parse(body));
    response.end();
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
});
test.afterAll(() => receiver.close());

test("a webhook is called for a new issue, and the project's key and websites can be changed", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Email").fill(`settings-${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("correct-horse");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("New project name").fill("Demo shop");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Settings" }).click();

  await page.getByLabel("Webhook address").fill(`http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`);
  await page.getByRole("button", { name: "Add alert" }).click();
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText("The test was delivered.")).toBeVisible();

  const key = page.locator(".api-key");
  const report = async (apiKey: string, origin?: string) => {
    const headers = { "content-type": "application/json", "x-api-key": apiKey, ...(origin && { origin }) };
    const body = JSON.stringify({ type: "TypeError", message: "cart is empty" });
    return (await fetch(`${API_URL}/api/ingest/events`, { method: "POST", headers, body })).status;
  };
  const oldKey = await key.innerText();
  expect(await report(oldKey)).toBe(202);
  expect(await report(oldKey)).toBe(202);
  await expect.poll(() => received.filter((alert) => !alert.test), { timeout: 15_000 }).toHaveLength(1);
  expect(received.at(-1)).toMatchObject({ reason: "NEW", issue: { title: "TypeError: cart is empty" } });

  await page.getByLabel("Websites that may send errors").fill("https://shop.example.com");
  await page.getByRole("button", { name: "Save websites" }).click();
  await expect(page.getByText("Websites saved")).toBeVisible();
  expect(await report(oldKey, "https://shop.example.com")).toBe(202);
  expect(await report(oldKey, "https://other.example.com")).toBe(403);

  await page.getByRole("button", { name: "Replace key…" }).click();
  await page.getByRole("button", { name: "Replace key now" }).click();
  await expect(page.getByText("Key replaced.")).toBeVisible();
  expect(await report(oldKey)).toBe(401);
  expect(await report(await key.innerText())).toBe(202);
  await page.getByLabel("Type “Demo shop” to confirm").fill("Demo shop");
  await page.getByRole("button", { name: "Delete project" }).click();
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Demo shop" })).toHaveCount(0);
});
