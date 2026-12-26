import { ingestEventSchema, type IngestEvent } from "@devpulse/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

type Sdk = typeof import("../src/index.js");

const options = { apiKey: "key-1", endpoint: "http://localhost:3104" };
const fetchMock = vi.fn();
let sdk: Sdk;
let listeners: [string, EventListener][];

beforeEach(async () => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 202 });
  vi.stubGlobal("fetch", fetchMock);
  listeners = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: unknown) => {
    listeners.push([type, listener as EventListener]);
    add(type, listener as EventListener);
  });
  vi.resetModules();
  sdk = await import("../src/index.js");
});

afterEach(() => {
  for (const [type, listener] of listeners) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const request = (index = 0) => fetchMock.mock.calls[index]![1] as RequestInit & { body: string };

/** Every body that is read must satisfy the server's contract. */
function sent(index = 0): IngestEvent {
  return ingestEventSchema.parse(JSON.parse(request(index).body));
}

function throwUncaught(error: unknown, init: ErrorEventInit = {}) {
  const event = new ErrorEvent("error", { error, message: "Uncaught", cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

function rejectUnhandled(reason: unknown) {
  const event = Object.assign(new Event("unhandledrejection", { cancelable: true }), { reason });
  window.dispatchEvent(event);
  return event;
}

function capture(error: unknown, extra?: unknown): IngestEvent {
  sdk.init(options);
  sdk.captureException(error, extra as Record<string, unknown>);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return sent();
}

test("sends a caught error with extra data as the contract describes", () => {
  sdk.init({ ...options, endpoint: "http://localhost:3104/" });
  sdk.captureException(new TypeError("boom"), { orderId: 7 });

  expect(fetchMock.mock.calls[0]![0]).toBe("http://localhost:3104/api/ingest/events");
  expect(request()).toMatchObject({
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "key-1" },
    keepalive: true,
    credentials: "omit",
  });
  expect(sent()).toMatchObject({
    type: "TypeError",
    message: "boom",
    browser: navigator.userAgent,
    payload: { orderId: 7 },
  });
  expect(sent().stackTrace).toContain("sdk.test.ts");
  expect(Date.parse(sent().timestamp!)).toBeGreaterThan(Date.now() - 5_000);
});

test("reports uncaught errors and unhandled rejections without handling them for the app", () => {
  const onerror = vi.fn();
  window.onerror = onerror;
  sdk.init(options);

  expect(throwUncaught(new RangeError("uncaught")).defaultPrevented).toBe(false);
  expect(rejectUnhandled(new Error("rejected")).defaultPrevented).toBe(false);

  expect(window.onerror).toBe(onerror);
  window.onerror = null;
  expect([sent(0).message, sent(1).message]).toEqual(["uncaught", "rejected"]);
});

test("a second init replaces the options and does not duplicate reports", () => {
  sdk.init(options);
  sdk.init({ ...options, apiKey: "key-2" });
  throwUncaught(new Error("once"));

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(request().headers).toMatchObject({ "x-api-key": "key-2" });
});

test("captureException before init does nothing, and the error can still be reported later", () => {
  const error = new Error("early");
  sdk.captureException(error);
  expect(fetchMock).not.toHaveBeenCalled();

  expect(capture(error).message).toBe("early");
});

test("invalid options warn and do not throw", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  sdk.init({ apiKey: "", endpoint: "x" });
  sdk.init({ apiKey: "x" } as never);
  sdk.init(undefined as never);
  sdk.captureException(new Error("x"));

  expect(warn).toHaveBeenCalledTimes(2);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("reports the same error object once", () => {
  sdk.init(options);
  const error = Object.freeze(new Error("same"));
  sdk.captureException(error);
  throwUncaught(error);
  rejectUnhandled(error);
  expect(fetchMock).toHaveBeenCalledTimes(1);

  sdk.captureException(new Error("same"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

class CustomError extends Error {
  override name = "CustomError";
}

test.each([
  ["subclass", new CustomError("custom"), "CustomError", "custom"],
  ["DOMException", new DOMException("stopped", "AbortError"), "AbortError", "stopped"],
  ["error-like object", { name: "ApiError", message: "bad" }, "ApiError", "bad"],
  ["empty message", new Error(), "Error", "(no message)"],
  ["string", "just text", "Error", "just text"],
  ["plain object", { code: 4 }, "Error", 'Non-error thrown: {"code":4}'],
  ["undefined", undefined, "Error", 'Non-error thrown: "undefined"'],
  ["null", null, "Error", "Non-error thrown: null"],
  ["BigInt", 5n, "Error", 'Non-error thrown: "5"'],
  ["symbol", Symbol("s"), "Error", 'Non-error thrown: "Symbol(s)"'],
])("describes a thrown %s", (_name, thrown, type, message) => {
  expect(capture(thrown)).toMatchObject({ type, message });
});

test("handles errors whose properties throw", () => {
  const throwing = {
    get(): never {
      throw new Error("getter");
    },
  };
  const hostile = Object.defineProperties(new Error("x"), { message: throwing, stack: throwing, name: throwing, cause: throwing });
  expect(capture(hostile).type).toBe("Error");
});

test("a revoked proxy does not throw", () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  expect(capture(proxy).message).toContain("[Unreadable]");
});

test("a getter that reports an error does not cause recursion", () => {
  const nested = {
    get value() {
      sdk.captureException(new Error("nested"), nested);
      return 1;
    },
  };
  expect(capture(new Error("outer"), nested).payload).toEqual({ value: 1 });
});

test("reports a cross-origin script error without an error object", () => {
  sdk.init(options);
  throwUncaught(null, { message: "Script error." });
  expect(sent()).toMatchObject({ type: "Error", message: "Script error." });
  expect(sent().stackTrace).toBeUndefined();

  throwUncaught(null, { message: "Uncaught null", filename: "https://a.test/app.js?token=1", lineno: 3, colno: 9 });
  expect(sent(1).stackTrace).toBe("at https://a.test/app.js:3:9");
});

test("adds causes to the stack trace, also when they are circular", () => {
  const cause = new TypeError("root cause");
  const error = new Error("outer", { cause });
  cause.cause = error;
  expect(capture(error).stackTrace).toContain("Caused by: TypeError: root cause");
});

test("turns extra into JSON", () => {
  const circular: Record<string, unknown> = { name: "loop" };
  circular.self = circular;
  const shared = { a: 1 };

  const { payload } = capture(new Error("x"), {
    circular,
    first: shared,
    second: shared,
    big: 12n,
    nan: NaN,
    fn: () => 1,
    missing: undefined,
    date: new Date(0),
    error: new Error("inner"),
    map: new Map(),
    element: document.createElement("input"),
    list: [undefined, 1],
    get broken() {
      throw new Error("getter");
    },
  });

  expect(payload).toMatchObject({
    circular: { name: "loop", self: "[Circular]" },
    first: { a: 1 },
    second: { a: 1 },
    big: "12",
    nan: "NaN",
    fn: "[Function]",
    date: "1970-01-01T00:00:00.000Z",
    error: { name: "Error", message: "inner" },
    map: "[object Map]",
    element: "[object HTMLInputElement]",
    list: ["undefined", 1],
    broken: "[Unreadable]",
  });
  expect(payload).not.toHaveProperty("missing");
});

test("wraps an extra value that is not an object", () => {
  expect(capture(new Error("x"), [1, 2]).payload).toEqual({ value: [1, 2] });
});

test("does not call toJSON on errors in extra, because it can expose request headers", () => {
  const httpError = Object.assign(new Error("401"), { toJSON: () => ({ authorization: "secret" }) });
  capture(new Error("x"), { httpError });
  expect(request().body).not.toContain("secret");
});

test("limits huge and deep extra data", () => {
  let deep: object = {};
  for (let index = 0; index < 10_000; index++) deep = { deep };
  capture(new Error("x"), {
    deep,
    text: "x".repeat(1_000_000),
    sparse: new Array(4_000_000_000),
    rows: Array.from({ length: 100_000 }, (_, id) => ({ id })),
  });
  expect(request().body.length).toBeLessThan(50_000);
  expect(request().body).toContain("[Truncated]");
});

test("a huge message keeps the stack frames", () => {
  const event = capture(new Error("m".repeat(1_000_000)));
  expect(event.message).toHaveLength(2_000);
  expect(event.stackTrace).toContain("sdk.test.ts");
});

test("sends large bodies without keepalive and stays below the server limit", () => {
  sdk.init(options);
  const large = new Error("large");
  large.stack = "漢".repeat(50_000);
  sdk.captureException(large);
  expect(request().keepalive).toBe(false);

  const huge = new Error("huge");
  huge.stack = "\u0001".repeat(60_000);
  sdk.captureException(huge, { note: "\u0001".repeat(30_000) });
  expect(new TextEncoder().encode(request(1).body).length).toBeLessThan(256 * 1024);
  expect(sent(1).message).toBe("huge");
});

test("counts keepalive bytes over all requests in flight", async () => {
  sdk.init(options);
  const extra = { text: "x".repeat(25_000) };
  for (let index = 0; index < 3; index++) sdk.captureException(new Error("x"), extra);
  expect([0, 1, 2].map((index) => request(index).keepalive)).toEqual([true, true, false]);

  await vi.waitFor(() => {
    sdk.captureException(new Error("x"), extra);
    expect(request(fetchMock.mock.calls.length - 1).keepalive).toBe(true);
  });
});

test("does not send query strings or fragments", () => {
  history.replaceState(null, "", "/reset?token=secret#secret");
  const error = new Error("x");
  error.stack = [
    "Error: x",
    "    at run (https://a.test/reset?token=secret:12:5)",
    "    at https://a.test/reset?at=10:20:30&token=secret#secret:7:1",
    "go@https://a.test/app.js:1:2",
  ].join("\n");
  const event = capture(error);

  expect(event.url).toBe(`${location.origin}/reset`);
  expect(event.stackTrace).toBe(
    [
      "Error: x",
      "    at run (https://a.test/reset:12:5)",
      "    at https://a.test/reset:7:1",
      "go@https://a.test/app.js:1:2",
    ].join("\n"),
  );
  expect(request().body).not.toContain("secret");
  expect(request().referrerPolicy).toBe("no-referrer");
  history.replaceState(null, "", "/");
});

test.each([
  ["missing", undefined],
  ["throwing", () => { throw new Error("no fetch"); }],
  ["rejecting", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["returning nothing", () => undefined],
  ["returning an error status", () => Promise.resolve({ ok: false, status: 500 })],
])("survives fetch %s", async (_name, implementation) => {
  vi.stubGlobal("fetch", implementation);
  sdk.init(options);
  expect(() => sdk.captureException(new Error("x"))).not.toThrow();
  // An unhandled rejection here would fail the test run.
  await new Promise((resolve) => setTimeout(resolve, 5));
});

test("does not report its own failed request", async () => {
  const failure = new TypeError("Failed to fetch");
  fetchMock.mockRejectedValue(failure);
  sdk.init(options);
  sdk.captureException(new Error("x"));
  await new Promise((resolve) => setTimeout(resolve, 5));
  rejectUnhandled(failure);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([1, 30_000])("does not loop when the app reports its failed requests after %i ms", async (delay) => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    const error = new Error("request failed");
    sdk.captureException(error);
    throw error;
  });
  sdk.init(options);
  sdk.captureException(new Error("x"));
  await vi.advanceTimersByTimeAsync(600_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("sends again after the pause that follows a failure", async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
  sdk.init(options);
  sdk.captureException(new Error("1"));
  await vi.advanceTimersByTimeAsync(4_000);
  sdk.captureException(new Error("2"));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1_000);
  sdk.captureException(new Error("3"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("limits open requests when the server does not answer", () => {
  fetchMock.mockReturnValue(new Promise(() => {}));
  sdk.init(options);
  for (let index = 0; index < 100; index++) sdk.captureException(new Error(`error ${index}`));
  expect(fetchMock).toHaveBeenCalledTimes(30);
});

test("limits an error that repeats in a loop, and still reports other errors", () => {
  sdk.init(options);
  for (let index = 0; index < 500; index++) sdk.captureException(new Error("same"));
  expect(fetchMock).toHaveBeenCalledTimes(20);
  sdk.captureException(new Error("different"));
  expect(sent(20).message).toBe("different");
});

test("allows 20 identical and 60 total errors a minute", async () => {
  vi.useFakeTimers();
  const { createThrottle } = await import("../src/throttle.js");
  const allow = createThrottle();
  const count = (times: number, key: (index: number) => string) =>
    Array.from({ length: times }, (_, index) => allow(key(index))).filter(Boolean).length;
  expect(count(100, () => "same")).toBe(20);
  expect(count(100, String)).toBe(40);
  vi.advanceTimersByTime(60_000);
  expect(count(100, () => "same")).toBe(20);
});

test("does not split errors without a position by page, and ignores ResizeObserver notices", () => {
  sdk.init(options);
  throwUncaught(undefined, { message: "ResizeObserver loop completed with undelivered notifications.", filename: location.href });
  expect(fetchMock).not.toHaveBeenCalled();
  throwUncaught(undefined, { message: "Script error.", filename: location.href, lineno: 0 });
  expect(sent().stackTrace).toBeUndefined();
});
