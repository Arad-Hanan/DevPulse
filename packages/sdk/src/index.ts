import type { IngestEventInput } from "@devpulse/shared";
import { describeError, describeErrorEvent, type ErrorDetails } from "./error.js";
import { toJson } from "./json.js";
import { createThrottle } from "./throttle.js";
import { createTransport, type Transport } from "./transport.js";

/** The server refuses bodies over 256 KB. */
const MAX_BODY_BYTES = 250_000;

export interface InitOptions {
  /** The project's API key. */
  apiKey: string;
  /** Base URL of the DevPulse server, for example `https://devpulse.example.com`. */
  endpoint: string;
}

const reported = new WeakSet<object>();
const allow = createThrottle();
let transport: Transport | undefined;
let listening = false;
let busy = false;

/** Starts reporting uncaught errors and unhandled promise rejections. Calling it again replaces the options. */
export function init(options: InitOptions): void {
  try {
    const { apiKey, endpoint } = options;
    if (!isText(apiKey) || !isText(endpoint)) {
      console.warn("[DevPulse] init needs an apiKey and an endpoint. Errors are not reported.");
      return;
    }
    if (!listening) {
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onUnhandledRejection);
      listening = true;
    }
    transport = createTransport(apiKey, endpoint, markReported);
  } catch {
    // The SDK must never break the app.
  }
}

/** Reports a caught error. `extra` is stored with the event. */
export function captureException(error: unknown, extra?: Record<string, unknown>): void {
  safely(() => {
    if (markReported(error)) send(describeError(error), extra);
  });
}

function onError(event: ErrorEvent): void {
  safely(() => {
    if (!(event instanceof ErrorEvent)) return;
    // A harmless notice from the browser, not an error in the app.
    if (event.message.startsWith("ResizeObserver loop")) return;
    if (event.error === undefined || event.error === null) send(describeErrorEvent(event));
    else if (markReported(event.error)) send(describeError(event.error));
  });
}

function onUnhandledRejection(event: PromiseRejectionEvent): void {
  safely(() => {
    if (markReported(event.reason)) send(describeError(event.reason));
  });
}

/** Swallows the SDK's own errors, and ignores reports made while one is being built, such as from a getter. */
function safely(report: () => void): void {
  if (!transport || busy) return;
  busy = true;
  try {
    report();
  } catch {
    // The SDK must never break the app.
  } finally {
    busy = false;
  }
}

/** Returns false when this error object was already reported. Primitives have no identity to compare. */
function markReported(error: unknown): boolean {
  if ((typeof error !== "object" && typeof error !== "function") || error === null) return true;
  if (reported.has(error)) return false;
  reported.add(error);
  return true;
}

function send(details: ErrorDetails, extra?: unknown): void {
  if (!allow(`${details.type}: ${details.message}`)) return;

  const event = {
    ...details,
    browser: navigator.userAgent,
    url: location.href.split(/[?#]/)[0],
    timestamp: new Date().toISOString(),
    payload: extra === undefined || extra === null ? undefined : toPayload(extra),
  } satisfies IngestEventInput;

  let body = JSON.stringify(event);
  let bytes = byteLength(body);
  if (bytes > MAX_BODY_BYTES) {
    body = JSON.stringify({ ...event, stackTrace: event.stackTrace?.slice(0, 10_000), payload: undefined });
    bytes = byteLength(body);
  }
  void transport?.send(body, bytes);
}

function toPayload(extra: unknown) {
  const json = toJson(extra);
  return typeof json === "object" && json !== null && !Array.isArray(json) ? json : { value: json };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
