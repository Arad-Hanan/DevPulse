import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppRoutes, createQueryClient } from "../src/App.js";

const id = "0198a000-0000-7000-8000-000000000001";
const time = "2026-12-26T10:00:00.000Z";
const project = { id, name: "Shop", apiKey: "dp_old", allowedOrigins: ["https://a.example.com"], createdAt: time };
const other = { ...project, id: id.replace(/1$/, "2"), name: "Other" };
const url = `/api/projects/${id}`;
const notFound = { status: 404, body: { error: { code: "not_found", message: "Project not found" } } };

type Reply = { status?: number; body?: unknown };
let replies: Record<string, Reply | (() => Reply | Promise<Reply>)>;
let calls: [call: string, body: unknown][];

beforeEach(() => {
  calls = [];
  replies = {
    "GET /api/auth/me": { body: { id, email: "dana@example.com", name: null } },
    "GET /api/projects": { body: [project, other] },
    [`GET ${url}`]: { body: project },
    [`GET ${url}/alerts`]: { body: [] },
    [`GET ${url}/source-maps`]: { body: { token: null, files: 0, releases: 0, bytes: 0, maxBytes: 200_000_000, retentionDays: 90 } },
    [`GET ${url}/issues?limit=1`]: { body: { items: [], nextCursor: null } },
    [`GET ${url}/issues?status=UNRESOLVED`]: { body: { items: [], nextCursor: null } },
  };
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${path}`;
    calls.push([call, init?.body ? JSON.parse(init.body as string) : undefined]);
    const reply = replies[call] ?? notFound;
    const { status = 200, body } = typeof reply === "function" ? await reply() : reply;
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(path = `/projects/${id}/settings`) {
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
  return Object.assign(client, { go: (to: string) => act(() => navigate(to)) });
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const sent = (call: string) => calls.filter(([name]) => name === call).map(([, body]) => body);

it("is linked from the project page", async () => {
  open(`/projects/${id}`);
  await userEvent.click(await screen.findByRole("link", { name: "Settings" }));
  expect(await screen.findByLabelText("Project name")).toBeTruthy();
});

it("renames the project and shows the new name everywhere", async () => {
  replies[`PATCH ${url}`] = { body: { ...project, name: "Store" } };
  open();
  const input = await screen.findByLabelText("Project name");
  await userEvent.clear(input);
  await userEvent.type(input, "Store{Enter}");
  expect(await screen.findByText("Name saved")).toBeTruthy();
  expect(sent(`PATCH ${url}`)).toEqual([{ name: "Store" }]);
  expect(screen.getByRole("link", { name: "← Store" })).toBeTruthy();
  expect(screen.getByLabelText("Type “Store” to confirm")).toBeTruthy();
});

it("names the wrong lines, and saves the websites once they are right", async () => {
  replies[`PATCH ${url}`] = { body: { ...project, allowedOrigins: ["https://b.example.com"] } };
  open();
  const input = await screen.findByLabelText<HTMLTextAreaElement>(/^Websites that may send errors/);
  expect(input.value).toBe("https://a.example.com");
  await userEvent.clear(input);
  await userEvent.type(input, "https://B.example.com/\n\nshop.example.com");
  await userEvent.click(button("Save websites"));
  expect(screen.getByText(/^Line 3, “shop.example.com”: Use a website address/)).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(sent(`PATCH ${url}`)).toEqual([]);

  await userEvent.type(input, "{Backspace>16/}");
  expect(screen.queryByText(/^Line 3/)).toBeNull();
  await userEvent.click(button("Save websites"));
  expect(await screen.findByText("Websites saved")).toBeTruthy();
  expect(sent(`PATCH ${url}`)).toEqual([{ allowedOrigins: ["https://B.example.com/"] }]);
  expect(input.value).toBe("https://b.example.com");
});

it("replaces the key only after a confirmation", async () => {
  replies[`POST ${url}/rotate-key`] = { body: { ...project, apiKey: "dp_new" } };
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Replace key…" }));
  expect(screen.getByText(/stop reporting errors until/)).toBeTruthy();
  await userEvent.click(button("Cancel"));
  expect(screen.queryByText(/stop reporting errors until/)).toBeNull();
  expect(document.activeElement).toBe(button("Replace key…"));
  expect(sent(`POST ${url}/rotate-key`)).toHaveLength(0);

  await userEvent.keyboard("{Enter}");
  await userEvent.tab();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByText("dp_new")).toBeTruthy();
  expect(screen.queryByText("dp_old")).toBeNull();
  expect(screen.getByText(/^Key replaced/)).toBeTruthy();
});

it("keeps the old key on screen when replacing fails", async () => {
  replies[`POST ${url}/rotate-key`] = { status: 503, body: { error: { code: "unavailable", message: "Try again later." } } };
  open();
  await userEvent.click(await screen.findByRole("button", { name: "Replace key…" }));
  await userEvent.click(button("Replace key now"));
  expect(await screen.findByText("Try again later.")).toBeTruthy();
  expect(screen.getByText("dp_old")).toBeTruthy();
});

it("deletes the project after its name is typed, without errors or old data", async () => {
  const client = open("/projects");
  await screen.findByRole("link", { name: "Shop" });
  client.go(`/projects/${id}`);
  await userEvent.click(await screen.findByRole("link", { name: "Settings" }));
  const errors: string[] = [];
  const observer = new MutationObserver(() => {
    if (screen.queryByText("Project not found") || screen.queryByText(/went wrong/)) errors.push(document.body.textContent!);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  let finish!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  replies[`DELETE ${url}`] = async () => {
    await finished;
    for (const call of Object.keys(replies)) if (call.startsWith(`GET ${url}`)) delete replies[call];
    // The list is slow, so that old data would be seen.
    replies["GET /api/projects"] = () => new Promise(() => {});
    return { status: 204 };
  };
  const input = await screen.findByLabelText("Type “Shop” to confirm");
  await userEvent.type(input, "shop{Enter}");
  expect(button("Delete project").disabled).toBe(true);
  await userEvent.clear(input);
  await userEvent.type(input, "Shop{Enter}");
  expect(sent(`DELETE ${url}`)).toHaveLength(1);
  expect(await screen.findByText(/^Deleting…/)).toBeTruthy();
  const before = calls.length;
  finish();

  expect(await screen.findByRole("heading", { name: "Projects" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Other" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Shop" })).toBeNull();
  await waitFor(() => expect(client.getQueryCache().findAll().filter(({ queryKey }) => queryKey.includes(id))).toEqual([]));
  expect(calls.slice(before).filter(([call]) => call.includes(id))).toEqual([]);
  observer.disconnect();
  expect(errors).toEqual([]);
});

it("explains why deleting failed and stays on the page", async () => {
  replies[`DELETE ${url}`] = { status: 500, body: { error: { code: "internal_error", message: "Something went wrong" } } };
  open();
  await userEvent.type(await screen.findByLabelText("Type “Shop” to confirm"), "Shop{Enter}");
  expect(await screen.findByText("Something went wrong")).toBeTruthy();
  expect(button("Delete project").disabled).toBe(false);
});

it.each(["/projects", `/projects/${id}`])("says on %s that new errors are refused", async (path) => {
  replies["GET /api/usage"] = { body: { maxBytes: 200_000_000, refusedUntil: time } };
  open(path);
  const notice = await screen.findByText("New errors are not being recorded.");
  expect(notice.parentElement?.textContent).toContain("200 MB");
});
