import { ingestEventSchema } from "@devpulse/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DevPulseEvent, InitOptions } from "../src/index.js";

const options = { apiKey: "key-1", endpoint: "http://localhost:3104" };
const labels = { environment: "production", release: "1.2.0" };
const fetchMock = vi.fn();
let sdk: typeof import("../src/index.js");

beforeEach(async () => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 202 });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.resetModules();
  sdk = await import("../src/index.js");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sent = (index = 0) => ingestEventSchema.parse(JSON.parse(fetchMock.mock.calls[index]![1].body));

test("sends the environment and release with each event", () => {
  sdk.init({ ...options, ...labels });
  sdk.captureException(new Error("1"));
  sdk.captureException(new Error("2"));
  expect(sent(0)).toMatchObject(labels);
  expect(sent(1)).toMatchObject(labels);
});

test("sends neither when they are not set, also after an earlier init that set them", () => {
  const warn = vi.spyOn(console, "warn");
  sdk.init({ ...options, ...labels });
  sdk.init({ ...options, environment: undefined });
  sdk.captureException(new Error("x"));
  const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
  expect(body).not.toHaveProperty("environment");
  expect(body).not.toHaveProperty("release");
  expect(warn).not.toHaveBeenCalled();
});

test("an event that waits for a retry keeps the values it was created with", async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
  sdk.init({ ...options, ...labels });
  sdk.captureException(new Error("early"));
  await vi.advanceTimersByTimeAsync(0);
  sdk.init({ ...options, environment: "staging", release: "2.0.0" });
  sdk.captureException(new Error("late"));
  await vi.advanceTimersByTimeAsync(5_000);

  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(sent(1)).toMatchObject({ message: "early", ...labels });
  expect(sent(2)).toMatchObject({ message: "late", environment: "staging", release: "2.0.0" });
});

test("beforeSend sees both and can change or remove them", () => {
  const seen: DevPulseEvent[] = [];
  sdk.init({
    ...options,
    ...labels,
    beforeSend(event) {
      seen.push(event);
      return { ...event, environment: "eu", release: undefined };
    },
  });
  sdk.captureException(new Error("x"));
  expect(seen[0]).toMatchObject(labels);
  expect(sent().environment).toBe("eu");
  expect(sent().release).toBeUndefined();
});

test("a wrong type from beforeSend is left out, and the event is still sent", () => {
  sdk.init({ ...options, ...labels, beforeSend: ((event: object) => ({ ...event, environment: 5 })) as never });
  sdk.captureException(new Error("x"));
  expect(sent().environment).toBeUndefined();
  expect(sent().release).toBe("1.2.0");
});

test.each([
  ["a number", 42],
  ["an object", { name: "production" }],
  ["a symbol", Symbol("production")],
])("ignores %s with a warning and still reports errors", (_name, environment) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  sdk.init({ ...options, release: "1.2.0", environment } as unknown as InitOptions);
  sdk.captureException(new Error("x"));
  expect(sent()).toMatchObject({ message: "x", release: "1.2.0" });
  expect(sent().environment).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
});

test("an option that throws when it is read does not lose errors", () => {
  sdk.init({
    ...options,
    get release(): string {
      throw new Error("getter");
    },
  });
  sdk.captureException(new Error("x"));
  expect(sent().message).toBe("x");
});

test("cuts long values to what the server accepts", () => {
  sdk.init({ ...options, environment: "e".repeat(1_000), release: "r".repeat(1_000_000) });
  sdk.captureException(new Error("x"));
  const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
  expect([body.environment.length, body.release.length]).toEqual([100, 200]);
});
