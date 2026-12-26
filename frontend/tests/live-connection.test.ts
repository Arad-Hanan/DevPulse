import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectLive } from "../src/lib/live-connection.js";

class FakeEventSource {
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  close() {
    this.readyState = 2;
  }
}

const projectId = "0198a000-0000-7000-8000-000000000001";
const issueA = "0198a000-0000-7000-8000-00000000000a";
const issueB = "0198a000-0000-7000-8000-00000000000b";
const latest = () => FakeEventSource.opened.at(-1)!;
const change = (issueId: string) => latest().onmessage!({ data: JSON.stringify({ type: "issue.changed", projectId, issueId }) });
const handlers = { onChanges: vi.fn(async (_ids: string[]) => {}), onGap: vi.fn(), onConnected: vi.fn() };
let disconnect: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeEventSource);
  FakeEventSource.opened = [];
  vi.clearAllMocks();
  disconnect = connectLive(projectId, handlers);
  latest().onopen!();
});
afterEach(() => {
  disconnect();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reports the first change at once and groups the ones that follow", async () => {
  change(issueA);
  expect(handlers.onChanges.mock.calls).toEqual([[[issueA]]]);
  for (let i = 0; i < 50; i++) change(i % 2 ? issueA : issueB);
  expect(handlers.onChanges).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(handlers.onChanges.mock.calls[1]).toEqual([[issueB, issueA]]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(handlers.onChanges).toHaveBeenCalledTimes(2);
});

it("lets a slow reload finish before starting the next one", async () => {
  handlers.onChanges.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 4_000)));
  change(issueA);
  await vi.advanceTimersByTimeAsync(500);
  change(issueB);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(handlers.onChanges).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(handlers.onChanges.mock.calls[1]).toEqual([[issueB]]);
});

it("reloads after a reconnection, but not after the first connection", () => {
  expect(handlers.onGap).not.toHaveBeenCalled();
  latest().onerror!();
  expect(handlers.onConnected).toHaveBeenLastCalledWith(false);
  latest().onopen!();
  expect(handlers.onConnected).toHaveBeenLastCalledWith(true);
  expect(handlers.onGap).toHaveBeenCalledTimes(1);
});

it("tries again after the server refuses the connection, until it is told to stop", () => {
  latest().readyState = FakeEventSource.CLOSED;
  latest().onerror!();
  vi.advanceTimersByTime(5_000);
  expect(FakeEventSource.opened).toHaveLength(2);
  latest().readyState = FakeEventSource.CLOSED;
  latest().onerror!();
  disconnect();
  vi.advanceTimersByTime(60_000);
  expect(FakeEventSource.opened).toHaveLength(2);
});
