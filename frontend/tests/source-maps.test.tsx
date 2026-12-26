import type { EventStack } from "@devpulse/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes, createQueryClient } from "../src/App.js";

const projectId = "0198a000-0000-7000-8000-000000000001";
const issueId = "0198a000-0000-7000-8000-000000000002";
const time = "2026-12-26T10:00:00.000Z";
const reported = "Error: boom\n    at e (https://shop.example.com/assets/index-DkX9a2bQ.js:1:900)";
const event = { id: issueId, issueId, message: "boom", stackTrace: reported, browser: null, url: null, payload: null, environment: null, release: "1.2.0", timestamp: time };
const issue = { id: issueId, projectId, title: "Error: boom", status: "UNRESOLVED", count: 1, environments: [], firstSeen: time, lastSeen: time };
const settings = { token: null, files: 0, releases: 0, bytes: 0, maxBytes: 200_000_000, retentionDays: 90 };
const settingsUrl = `/api/projects/${projectId}/source-maps`;
const stackUrl = `GET /api/issues/${issueId}/events/${issueId}/stack`;

type Reply = { status?: number; body?: unknown };
let replies: Record<string, Reply | (() => Reply)>;
let calls: string[];

beforeEach(() => {
  calls = [];
  replies = {
    "GET /api/auth/me": { body: { id: projectId, email: "dana@example.com", name: null } },
    [`GET /api/projects/${projectId}`]: { body: { id: projectId, name: "Shop", apiKey: "dp_key", allowedOrigins: [], createdAt: time } },
    [`GET /api/projects/${projectId}/alerts`]: { body: [] },
    [`GET ${settingsUrl}`]: { body: settings },
    [`GET /api/issues/${issueId}`]: { body: issue },
    [`GET /api/issues/${issueId}/events`]: { body: { items: [event], nextCursor: null } },
  };
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${path}`;
    calls.push(call);
    if (path.includes("/stats?")) return Response.json({ buckets: [{ start: time, count: 3 }], retentionDays: 30 });
    const reply = replies[call] ?? { status: 404, body: { error: { code: "not_found", message: `No reply for ${call}` } } };
    const { status = 200, body } = typeof reply === "function" ? reply() : reply;
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (path: string) =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const openIssue = (stack: Partial<EventStack>) => {
  replies[stackUrl] = { body: { stackTrace: null, reason: null, minified: true, file: null, ...stack } };
  open(`/projects/${projectId}/issues/${issueId}`);
};
const openSettings = () => open(`/projects/${projectId}/settings`);
const button = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });

it("shows the original stack trace, and the reported one on request", async () => {
  openIssue({ stackTrace: "Error: boom\n    at pay (src/cart.ts:3:3)" });
  expect(await screen.findByText(/at pay \(src\/cart\.ts:3:3\)/)).toBeTruthy();
  expect(screen.queryByText(/index-DkX9a2bQ/)).toBeNull();
  await userEvent.click(await button("As reported"));
  expect(screen.getByText(/index-DkX9a2bQ/)).toBeTruthy();
  expect((await button("As reported")).getAttribute("aria-pressed")).toBe("true");
  await userEvent.click(await button("Original code"));
  expect(screen.getByText(/src\/cart/)).toBeTruthy();
});

it.each([
  ["no_release", /pass a release to init/],
  ["no_maps", /release “1.2.0” has no source maps/],
  ["no_match", /none for \/assets\/index-DkX9a2bQ\.js/],
  ["no_position", /does not fit this error/],
] as const)("explains %s next to the reported stack trace", async (reason, text) => {
  openIssue({ reason, file: "/assets/index-DkX9a2bQ.js" });
  const link = await screen.findByRole("link", { name: "Set up source maps" });
  expect(link.getAttribute("href")).toBe(`/projects/${projectId}/settings`);
  expect(link.parentElement!.textContent).toMatch(text);
  expect(screen.getByText(/at e \(https/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "As reported" })).toBeNull();
});

it("says nothing about source maps when the code is not minified", async () => {
  openIssue({ reason: "no_maps", minified: false });
  expect(await screen.findByText(/at e \(https/)).toBeTruthy();
  await vi.waitFor(() => expect(calls).toContain(stackUrl));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText(/source map/i)).toBeNull();
});

it("does not ask for the original of an event without a stack trace", async () => {
  replies[`GET /api/issues/${issueId}/events`] = { body: { items: [{ ...event, stackTrace: null }], nextCursor: null } };
  open(`/projects/${projectId}/issues/${issueId}`);
  expect(await screen.findByText("This error had no stack trace.")).toBeTruthy();
  expect(calls).not.toContain(stackUrl);
});

it("keeps the reported stack trace when loading the original one fails", async () => {
  replies[stackUrl] = { status: 429, body: { error: { code: "rate_limited", message: "Too many requests" } } };
  open(`/projects/${projectId}/issues/${issueId}`);
  expect(await screen.findByText("Too many requests")).toBeTruthy();
  expect(screen.getByText(/at e \(https/)).toBeTruthy();
});

it("creates a token, shows it once with the command, and replaces and removes it after a question", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const withToken = { body: { ...settings, token: { createdAt: time }, files: 1_200, releases: 1, bytes: 4_230_000 } };
  replies[`POST ${settingsUrl}/token`] = () => {
    replies[`GET ${settingsUrl}`] = withToken;
    return { status: 201, body: { token: "dpu_new" } };
  };
  openSettings();
  expect(await screen.findByText(/^No source maps are stored/)).toBeTruthy();
  expect(screen.queryByText(/devpulse-upload/)).toBeNull();

  const create = await button("Create upload token");
  create.focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByText("dpu_new")).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(await button("Replace token…"));
  expect(screen.getByText(/^npx --no devpulse-upload dist --release 1\.2\.0 --endpoint http/).textContent).not.toContain("dpu_new");
  expect(screen.getByText(/^1,200 source maps from 1 release, using 4\.2 of 200 MB/)).toBeTruthy();

  await userEvent.click(await button("Replace token…"));
  await userEvent.click(await button("Remove token…"));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(calls.filter((call) => !call.startsWith("GET"))).toEqual([`POST ${settingsUrl}/token`]);

  confirm.mockReturnValue(true);
  replies[`DELETE ${settingsUrl}/token`] = () => {
    replies[`GET ${settingsUrl}`] = { body: settings };
    return { status: 204 };
  };
  await userEvent.click(await button("Remove token…"));
  expect(await screen.findByText("The upload token was removed.")).toBeTruthy();
  expect(screen.queryByText("dpu_new")).toBeNull();
  expect(document.activeElement).toBe(await button("Create upload token"));
});

it("does not show an existing token, and deletes all source maps after a question", async () => {
  vi.stubGlobal("confirm", () => true);
  replies[`GET ${settingsUrl}`] = { body: { ...settings, token: { createdAt: time }, files: 1, releases: 1, bytes: 2_000 } };
  replies[`DELETE ${settingsUrl}`] = () => {
    replies[`GET ${settingsUrl}`] = { body: { ...settings, token: { createdAt: time } } };
    return { status: 204 };
  };
  openSettings();
  expect(await screen.findByText(/It cannot be shown again/)).toBeTruthy();
  await userEvent.click(await button("Delete all source maps…"));
  expect(await screen.findByText(/^No source maps are stored/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete all source maps…" })).toBeNull();
});
