import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { AppRoutes, createQueryClient } from "../src/App.js";

const projectId = "0198a000-0000-7000-8000-000000000001";
const issueId = "0198a000-0000-7000-8000-000000000002";
const time = "2026-12-26T10:00:00.000Z";
const user = { id: projectId, email: "dana@example.com", name: null };
const project = { id: projectId, name: "Shop", apiKey: "dp_test", allowedOrigins: [], createdAt: time };
const issue = { id: issueId, projectId, title: "TypeError: boom", status: "UNRESOLVED", count: 1, environments: ["production"], firstSeen: time, lastSeen: time };
const environmentsPath = `/api/projects/${projectId}/environments`;
const listPath = `/api/projects/${projectId}/issues`;
const CHART_NOTE = "The chart and the event counts include all environments.";

type Reply = { status?: number; body: unknown };

/** Answers requests from a "METHOD /path" table and records what was sent. */
function fakeServer(replies: Record<string, Reply>) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    calls.push(call);
    if (url.includes("/stats?")) return Response.json({ buckets: [{ start: time, count: 3 }], retentionDays: 30 });
    const reply = replies[call] ?? { status: 404, body: { error: { code: "not_found", message: `No reply for ${call}` } } };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  return calls;
}

/** A project with one issue, seen in production. Lists with any other filter are empty. */
function fakeProject(environments: string[]) {
  const names = { body: environments };
  const replies: Record<string, Reply> = {
    "GET /api/auth/me": { body: user },
    [`GET /api/projects/${projectId}`]: { body: project },
    [`GET ${environmentsPath}`]: names,
  };
  const found = ["?limit=1", "?status=UNRESOLVED", "?status=UNRESOLVED&environment=production"];
  const calls = fakeServer(
    new Proxy(replies, {
      get(target, call: string) {
        if (!call.startsWith(`GET ${listPath}?`)) return target[call];
        return { body: { items: found.includes(call.slice(`GET ${listPath}`.length)) ? [issue] : [], nextCursor: null } };
      },
    }),
  );
  return { calls, names };
}

let sendLive: (event: { data: string }) => void;

function open(path: string) {
  vi.stubGlobal("EventSource", class {
    set onmessage(handler: typeof sendLive) {
      sendLive = handler;
    }
    close() {}
  });
  let navigate: NavigateFunction;
  let query = "";
  const Navigator = () => {
    navigate = useNavigate();
    query = useLocation().search;
    return null;
  };
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Navigator />
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { back: () => act(() => navigate(-1)), params: () => Object.fromEntries(new URLSearchParams(query)) };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const findSelect = () => screen.findByRole<HTMLSelectElement>("combobox", { name: "Filter issues by environment" });
const options = (select: HTMLSelectElement) => Array.from(select.options, (option) => option.text);

it("filters by environment, keeps the choice with other filters and undoes it with the back button", async () => {
  fakeProject(["production", "staging"]);
  const page = open(`/projects/${projectId}`);
  const select = await findSelect();
  expect(options(select)).toEqual(["All environments", "production", "staging"]);
  expect(select.value).toBe("");
  expect(screen.queryByText(CHART_NOTE)).toBeNull();

  await userEvent.selectOptions(select, "production");
  expect(await screen.findByRole("link", { name: "TypeError: boom" })).toBeTruthy();
  expect(screen.getByText(CHART_NOTE)).toBeTruthy();
  await userEvent.selectOptions(select, "staging");
  expect(await screen.findByText("No unresolved issues in “staging”.")).toBeTruthy();

  await userEvent.click(screen.getByRole("link", { name: "Resolved" }));
  await userEvent.type(screen.getByLabelText("Search issues by title"), "cart");
  expect(await screen.findByText("No resolved issues match “cart” in “staging”.")).toBeTruthy();
  expect(page.params()).toEqual({ status: "RESOLVED", search: "cart", environment: "staging" });

  page.back();
  expect((await findSelect()).value).toBe("production");
  expect(await screen.findByRole("link", { name: "TypeError: boom" })).toBeTruthy();
  page.back();
  expect((await findSelect()).value).toBe("");
});

it("keeps text that was just typed when an environment is chosen", async () => {
  fakeProject(["production", "staging"]);
  const page = open(`/projects/${projectId}`);
  const select = await findSelect();
  await userEvent.type(screen.getByLabelText("Search issues by title"), "cart");
  await userEvent.selectOptions(select, "staging");
  expect(await screen.findByText("No unresolved issues match “cart” in “staging”.")).toBeTruthy();
  expect(page.params()).toEqual({ search: "cart", environment: "staging" });
});

it("shows a value from the address that is not in the list", async () => {
  fakeProject(["production"]);
  open(`/projects/${projectId}?environment=old++one&status=ALL`);
  const select = await findSelect();
  expect(options(select)).toEqual(["All environments", "old  one", "production"]);
  expect(select.value).toBe("old  one");
  await userEvent.selectOptions(select, "All environments");
  expect(options(select)).toEqual(["All environments", "production"]);
});

it("has no select without environments, but a way out of a filter from the address", async () => {
  const { calls } = fakeProject([]);
  const page = open(`/projects/${projectId}?environment=${"x".repeat(150)}`);
  await userEvent.click(await screen.findByRole("button", { name: "Show all environments" }));
  expect(await screen.findByRole("link", { name: "TypeError: boom" })).toBeTruthy();
  expect(page.params()).toEqual({});
  expect(calls).toContain(`GET ${environmentsPath}`);
  // The server refuses more than 100 characters.
  expect(calls).toContain(`GET ${listPath}?status=UNRESOLVED&environment=${"x".repeat(100)}`);
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("finds a new environment after a while, and does not ask on every live message", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls, names } = fakeProject([]);
  open(`/projects/${projectId}`);
  await screen.findByRole("link", { name: "TypeError: boom" });
  const count = (call: string) => calls.filter((item) => item === call).length;
  const listsBefore = count(`GET ${listPath}?status=UNRESOLVED`);

  names.body = ["production"];
  for (let i = 0; i < 5; i++) {
    sendLive({ data: JSON.stringify({ type: "issue.changed", projectId, issueId }) });
    await act(() => vi.advanceTimersByTimeAsync(1_500));
  }
  expect(count(`GET ${listPath}?status=UNRESOLVED`)).toBeGreaterThanOrEqual(listsBefore + 5);
  expect(count(`GET ${environmentsPath}`)).toBe(1);

  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(options(await findSelect())).toEqual(["All environments", "production"]);
});

it("shows the environment and release of an event only when present", async () => {
  const event = { id: projectId, issueId, message: "first", stackTrace: null, browser: null, url: null, payload: null, environment: "production", release: "1.2.0", timestamp: time };
  fakeServer({
    "GET /api/auth/me": { body: user },
    [`GET /api/issues/${issueId}`]: { body: issue },
    [`GET /api/issues/${issueId}/events`]: {
      body: { items: [event, { ...event, id: issueId, message: "second", environment: null, release: null }], nextCursor: null },
    },
  });
  open(`/projects/${projectId}/issues/${issueId}`);
  expect((await screen.findByText("Environment")).nextElementSibling!.textContent).toBe("production");
  expect(screen.getByText("Release").nextElementSibling!.textContent).toBe("1.2.0");
  await userEvent.click(screen.getByRole("button", { name: /second/ }));
  expect(screen.queryByText("Environment")).toBeNull();
  expect(screen.queryByText("Release")).toBeNull();
});
