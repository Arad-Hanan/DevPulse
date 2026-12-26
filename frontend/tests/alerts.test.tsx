import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes, createQueryClient } from "../src/App.js";

const projectId = "0198a000-0000-7000-8000-000000000001";
const time = "2026-12-26T10:00:00.000Z";
const user = { id: projectId, email: "dana@example.com", name: null };
const project = { id: projectId, name: "Shop", apiKey: "dp_test", allowedOrigins: [], createdAt: time };
const rule = {
  id: "0198a000-0000-7000-8000-000000000003",
  url: "https://hooks.example.test/a",
  secret: "the-secret",
  onNew: true,
  onReturned: true,
  enabled: true,
  createdAt: time,
  lastDelivery: null as object | null,
};
const list = `/api/projects/${projectId}/alerts`;
const one = `${list}/${rule.id}`;

type Reply = { status?: number; body: unknown };

/** Answers requests from a "METHOD /path" table and records the changes that were asked for. */
function fakeServer(replies: Record<string, Reply>) {
  const calls: { call: string; body: unknown }[] = [];
  const all: Record<string, Reply> = {
    "GET /api/auth/me": { body: user },
    [`GET /api/projects/${projectId}`]: { body: project },
    ...replies,
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = `${init?.method ?? "GET"} ${url}`;
    if (!call.startsWith("GET ")) calls.push({ call, body: init?.body && JSON.parse(String(init.body)) });
    const reply = all[call] ?? { status: 404, body: { error: { code: "not_found", message: `No reply for ${call}` } } };
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  return calls;
}

function open() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[`/projects/${projectId}/settings`]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const confirm = vi.fn();
beforeEach(() => {
  confirm.mockReset();
  vi.stubGlobal("confirm", confirm);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const group = () => screen.findByRole("group", { name: rule.url });
const checked = (element: HTMLElement) => (element as HTMLInputElement).checked;

describe("alert settings", () => {
  it("adds an alert with the chosen reasons", async () => {
    const rules: Reply = { body: [] };
    const calls = fakeServer({ [`GET ${list}`]: rules, [`POST ${list}`]: { status: 201, body: rule } });
    open();
    await userEvent.type(await screen.findByLabelText("Webhook address"), rule.url);
    await userEvent.click(screen.getByLabelText("A resolved issue returns"));
    rules.body = [rule];
    await userEvent.click(screen.getByRole("button", { name: "Add alert" }));
    expect(await group()).toBeTruthy();
    expect(calls).toEqual([{ call: `POST ${list}`, body: { url: rule.url, onNew: true, onReturned: false } }]);
    expect((screen.getByLabelText("Webhook address") as HTMLInputElement).value).toBe("");
  });

  it("changes one setting and shows why a change was refused", async () => {
    const rules: Reply = { body: [rule] };
    const patch: Reply = { body: { ...rule, enabled: false } };
    const calls = fakeServer({ [`GET ${list}`]: rules, [`PATCH ${one}`]: patch });
    open();
    const item = within(await group());
    rules.body = [patch.body];
    await userEvent.click(item.getByLabelText("Turned on"));
    expect(checked(item.getByLabelText("Turned on"))).toBe(false);
    expect(calls).toEqual([{ call: `PATCH ${one}`, body: { enabled: false } }]);

    Object.assign(patch, { status: 400, body: { error: { code: "invalid_request", message: "Choose at least one reason" } } });
    await userEvent.click(item.getByLabelText("New issues"));
    expect((await item.findByRole("alert")).textContent).toContain("Choose at least one reason");
    expect(checked(item.getByLabelText("New issues"))).toBe(true);
  });

  it("keeps showing a change while another one is saved", async () => {
    const patch: Reply = { body: rule };
    fakeServer({ [`GET ${list}`]: { body: [rule] }, [`PATCH ${one}`]: patch });
    const answer = fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (init?.method === "PATCH" ? new Promise(() => {}) : answer(url, init)));
    open();
    const item = within(await group());
    await userEvent.click(item.getByLabelText("Turned on"));
    await userEvent.click(item.getByLabelText("Returned issues"));
    expect(checked(item.getByLabelText("Turned on"))).toBe(false);
    expect(checked(item.getByLabelText("Returned issues"))).toBe(false);
  });

  it("deletes only after a confirmation and then moves the focus to the heading", async () => {
    const rules: Reply = { body: [rule] };
    const calls = fakeServer({ [`GET ${list}`]: rules, [`DELETE ${one}`]: { status: 204, body: null } });
    open();
    const button = within(await group()).getByRole("button", { name: "Delete" });
    confirm.mockReturnValue(false);
    await userEvent.click(button);
    expect(calls).toEqual([]);

    confirm.mockReturnValue(true);
    rules.body = [];
    await userEvent.click(button);
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Alerts" })));
    expect(screen.queryByText(rule.url)).toBeNull();
    expect(calls.map(({ call }) => call)).toEqual([`DELETE ${one}`]);
  });

  it("shows the result of a test", async () => {
    const result: Reply = { body: { ok: false, error: "The server answered with status 404" } };
    fakeServer({ [`GET ${list}`]: { body: [rule] }, [`POST ${one}/test`]: result });
    open();
    const item = within(await group());
    await userEvent.click(item.getByRole("button", { name: "Send a test" }));
    expect(await item.findByText("The test failed. The server answered with status 404.")).toBeTruthy();
    result.body = { ok: true, error: null };
    await userEvent.click(item.getByRole("button", { name: "Send a test" }));
    expect(await item.findByText("The test was delivered.")).toBeTruthy();
  });

  it("hides the secret until asked for", async () => {
    fakeServer({ [`GET ${list}`]: { body: [rule] } });
    open();
    const item = within(await group());
    expect(item.queryByText("the-secret")).toBeNull();
    await userEvent.click(item.getByRole("button", { name: "Show signing secret" }));
    expect(item.getByText("the-secret")).toBeTruthy();
    await userEvent.click(item.getByRole("button", { name: "Hide signing secret" }));
    expect(item.queryByText("the-secret")).toBeNull();
  });

  it.each([
    [null, "No alerts yet."],
    [{ reason: "NEW", status: "SENT", error: null }, "Last alert: new issue"],
    [{ reason: "RETURNED", status: "FAILED", error: "The server name was not found" }, "Not delivered. The server name was not found."],
    [{ reason: "NEW", status: "PENDING", error: "The connection failed" }, "The connection failed. Trying again soon."],
  ])("tells how the last alert went: %j", async (last, text) => {
    fakeServer({ [`GET ${list}`]: { body: [{ ...rule, lastDelivery: last && { ...last, createdAt: time } }] } });
    open();
    expect((await group()).textContent).toContain(text);
  });

  it("offers no more than 10 alerts", async () => {
    const rules = Array.from({ length: 10 }, (_, i) => ({ ...rule, id: rule.id.slice(0, -1) + i.toString(16) }));
    fakeServer({ [`GET ${list}`]: { body: rules } });
    open();
    expect(await screen.findByText(/up to 10 alerts/)).toBeTruthy();
    expect(screen.queryByLabelText("Webhook address")).toBeNull();
  });
});
