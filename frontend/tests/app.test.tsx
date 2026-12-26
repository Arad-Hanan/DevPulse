import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppRoutes, createQueryClient } from "../src/App.js";
import { timeAgo } from "../src/lib/time.js";

const projectId = "0198a000-0000-7000-8000-000000000001";
const issueId = "0198a000-0000-7000-8000-000000000002";
const time = "2026-12-26T10:00:00.000Z";
const user = { id: projectId, email: "dana@example.com", name: null };
const project = { id: projectId, name: "Shop", apiKey: "dp_test", allowedOrigins: [], createdAt: time };
const issue = { id: issueId, projectId, title: "TypeError: boom", status: "UNRESOLVED", count: 1234, environments: [], firstSeen: time, lastSeen: time };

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

function open(path: string) {
  vi.stubGlobal("EventSource", class { close() {} });
  const client = createQueryClient();
  let navigate: NavigateFunction;
  const Navigator = () => {
    navigate = useNavigate();
    return null;
  };
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Navigator />
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return Object.assign(client, { go: (to: string | number) => act(() => navigate(to as string)) });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const loggedOut = { status: 401, body: { error: { code: "unauthenticated", message: "You need to log in" } } };

describe("dashboard", () => {
  it("sends a visitor to the login page and shows why login failed", async () => {
    fakeServer({
      "GET /api/auth/me": loggedOut,
      "POST /api/auth/login": { status: 401, body: { error: { code: "invalid_credentials", message: "Wrong email or password" } } },
    });
    open("/projects");
    await userEvent.type(await screen.findByLabelText("Email"), "dana@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "wrong-password");
    await userEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Wrong email or password");
  });

  it("opens the projects page after a successful login", async () => {
    fakeServer({
      "GET /api/auth/me": loggedOut,
      "POST /api/auth/login": { body: user },
      "GET /api/projects": { body: [project] },
    });
    open("/login");
    await userEvent.type(await screen.findByLabelText("Email"), "dana@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "correct-horse");
    await userEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByRole("link", { name: "Shop" })).toBeTruthy();
  });

  it("asks the server for unresolved issues first, and for others when the filter changes", async () => {
    const list = `/api/projects/${projectId}/issues`;
    const calls = fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/projects/${projectId}`]: { body: project },
      [`GET ${list}?limit=1`]: { body: { items: [issue], nextCursor: null } },
      [`GET ${list}?status=UNRESOLVED`]: { body: { items: [issue], nextCursor: null } },
      [`GET ${list}?status=RESOLVED`]: { body: { items: [], nextCursor: null } },
    });
    open(`/projects/${projectId}`);
    expect(await screen.findByRole("link", { name: "TypeError: boom" })).toBeTruthy();
    expect(screen.getByText("1,234")).toBeTruthy();
    await userEvent.click(screen.getByRole("link", { name: "Resolved" }));
    expect(await screen.findByText("No resolved issues.")).toBeTruthy();
    expect(calls).toContain(`GET ${list}?status=RESOLVED`);
  });

  it("searches after a pause in typing and keeps the text when the filter changes", async () => {
    const list = `/api/projects/${projectId}/issues`;
    const empty = { body: { items: [], nextCursor: null } };
    const calls = fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/projects/${projectId}`]: { body: project },
      [`GET ${list}?limit=1`]: { body: { items: [issue], nextCursor: null } },
      [`GET ${list}?status=UNRESOLVED`]: { body: { items: [issue], nextCursor: null } },
      [`GET ${list}?status=UNRESOLVED&search=cart`]: empty,
      [`GET ${list}?status=RESOLVED&search=cart`]: empty,
    });
    open(`/projects/${projectId}`);
    await userEvent.type(await screen.findByLabelText("Search issues by title"), "cart");
    expect(await screen.findByText("No unresolved issues match “cart”.")).toBeTruthy();
    expect(calls.filter((call) => call.includes("search="))).toEqual([`GET ${list}?status=UNRESOLVED&search=cart`]);
    await userEvent.click(screen.getByRole("link", { name: "Resolved" }));
    expect(await screen.findByText("No resolved issues match “cart”.")).toBeTruthy();
  });

  it("shows the right occurrence after going back from another issue", async () => {
    const other = issueId.replace(/2$/, "3");
    const event = (id: string, message: string) => ({ id, issueId: id, message, stackTrace: null, browser: null, url: null, payload: null, environment: null, release: null, timestamp: time });
    fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/issues/${issueId}`]: { body: issue },
      [`GET /api/issues/${issueId}/events`]: { body: { items: [event(issueId, "first")], nextCursor: null } },
      [`GET /api/issues/${other}`]: { body: { ...issue, id: other } },
      [`GET /api/issues/${other}/events`]: { body: { items: [event(other, "second")], nextCursor: null } },
    });
    const go = open(`/projects/${projectId}/issues/${issueId}`).go;
    expect(await screen.findByText("first", { selector: "dd" })).toBeTruthy();
    go(`/projects/${projectId}/issues/${other}`);
    expect(await screen.findByText("second", { selector: "dd" })).toBeTruthy();
    go(-1);
    expect(await screen.findByText("first", { selector: "dd" })).toBeTruthy();
    expect(screen.queryByText("second", { selector: "dd" })).toBeNull();
  });

  it("keeps the chart of a new project when a filter finds nothing", async () => {
    const list = `/api/projects/${projectId}/issues`;
    const empty = { body: { items: [], nextCursor: null } };
    fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/projects/${projectId}`]: { body: project },
      [`GET ${list}?limit=1`]: empty,
      [`GET ${list}?status=UNRESOLVED`]: { body: { items: [issue], nextCursor: null } },
      [`GET ${list}?status=RESOLVED`]: empty,
    });
    open(`/projects/${projectId}`);
    await userEvent.click(await screen.findByRole("button", { name: "7 days" }));
    await userEvent.click(screen.getByRole("link", { name: "Resolved" }));
    expect(await screen.findByText("No resolved issues.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "7 days" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("stops reconnecting when the project was deleted elsewhere", async () => {
    const project$ = `GET /api/projects/${projectId}`;
    const list = `/api/projects/${projectId}/issues`;
    const found = { body: { items: [issue], nextCursor: null } };
    const replies: Record<string, Reply> = {
      "GET /api/auth/me": { body: user },
      [project$]: { body: project },
      [`GET ${list}?limit=1`]: found,
      [`GET ${list}?status=UNRESOLVED`]: found,
    };
    fakeServer(replies);
    open(`/projects/${projectId}`);
    const sources: { onerror?: () => void }[] = [];
    const close = vi.fn();
    vi.stubGlobal("EventSource", class {
      static CLOSED = 2;
      readyState = 2;
      onerror?: () => void;
      close = close;
      constructor() {
        sources.push(this);
      }
    });
    expect(await screen.findByRole("link", { name: issue.title })).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    replies[project$] = { status: 404, body: { error: { code: "not_found", message: "Project not found" } } };
    act(() => sources[0]!.onerror!());
    expect(await screen.findByText("Project not found")).toBeTruthy();
    expect(close).toHaveBeenCalled();
  });

  it("shows how to connect an app until the first error arrives", async () => {
    const list = `/api/projects/${projectId}/issues`;
    const empty = { body: { items: [], nextCursor: null } };
    fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/projects/${projectId}`]: { body: project },
      [`GET ${list}?limit=1`]: empty,
      [`GET ${list}?status=UNRESOLVED`]: empty,
    });
    open(`/projects/${projectId}`);
    expect((await screen.findByText("Connect an app")).closest("details")!.open).toBe(true);
  });

  it("returns to the login page when the session expires", async () => {
    fakeServer({ "GET /api/auth/me": { body: user }, "GET /api/projects": loggedOut });
    open("/projects");
    expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();
  });

  it("keeps showing the event being read after it leaves the list", async () => {
    const event = (n: number) => ({ id: `0198a000-0000-7000-8000-0000000001${n}`, issueId, message: `event ${n}`, stackTrace: null, browser: null, url: null, payload: null, environment: null, release: null, timestamp: time });
    const events = { body: { items: [event(10)], nextCursor: null } };
    fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/issues/${issueId}`]: { body: issue },
      [`GET /api/issues/${issueId}/events`]: events,
    });
    const client = open(`/projects/${projectId}/issues/${issueId}`);
    expect(await screen.findByText("event 10", { selector: "dd" })).toBeTruthy();
    events.body = { items: [event(11)], nextCursor: null };
    await client.invalidateQueries();
    expect(await screen.findByText("event 11")).toBeTruthy();
    expect(screen.getByText("event 10", { selector: "dd" })).toBeTruthy();
  });

  it("shows a reported URL as text, not as a link that could run code", async () => {
    const event = { id: projectId, issueId, message: "boom", stackTrace: null, browser: null, url: "javascript:alert(1)", payload: null, environment: null, release: null, timestamp: time };
    fakeServer({
      "GET /api/auth/me": { body: user },
      [`GET /api/issues/${issueId}`]: { body: issue },
      [`GET /api/issues/${issueId}/events`]: { body: { items: [event], nextCursor: null } },
    });
    open(`/projects/${projectId}/issues/${issueId}`);
    expect((await screen.findByText("javascript:alert(1)")).closest("a")).toBeNull();
  });
});

describe("timeAgo", () => {
  const now = Date.parse(time);
  it.each([
    [0, "just now"],
    [59, "just now"],
    [60, "1 minute ago"],
    [3 * 3_600, "3 hours ago"],
    [86_400, "yesterday"],
    [40 * 86_400, "Nov 16, 2026"],
  ])("%i seconds ago is %s", (seconds, expected) => {
    expect(timeAgo(new Date(now - seconds * 1000).toISOString(), now)).toBe(expected);
  });
});
