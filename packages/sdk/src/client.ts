import type { IngestEventInput } from "@devpulse/shared";
import { describeError, MAX_MESSAGE, MAX_STACK, MAX_TYPE, type ErrorDetails } from "./error.js";
import { read, toJson, toJsonUnchanged, type Json } from "./json.js";
import { createThrottle } from "./throttle.js";
import { createTransport, type Transport } from "./transport.js";

/** The server refuses bodies over 256 KB. */
const MAX_BODY_BYTES = 250_000;

export interface InitOptions {
  /** The project's API key. */
  apiKey: string;
  /** Base URL of the DevPulse server, for example `https://devpulse.example.com`. */
  endpoint: string;
  /** Where the app runs, such as "production". At most 100 characters. */
  environment?: string | undefined;
  /** The version of the app. At most 200 characters. */
  release?: string | undefined;
  /**
   * Called with each event before it is sent. Return the event, changed or not, or null to drop it.
   * The event is also dropped when this throws or returns anything else, including a promise.
   */
  beforeSend?: (event: DevPulseEvent) => DevPulseEvent | null;
}

/** What is sent for one error. */
export interface DevPulseEvent {
  type: string;
  message: string;
  stackTrace?: string;
  browser?: string;
  url?: string;
  environment?: string;
  release?: string;
  /** When the error happened, as an ISO 8601 date. */
  timestamp: string;
  payload?: Record<string, unknown>;
}

/** The differences between browsers and Node.js. */
export interface Platform {
  clean(text: string): string;
  /** Fields that describe where the error happened. */
  context(): Pick<DevPulseEvent, "browser" | "url" | "payload">;
}

export interface Client {
  /** Returns false, after a warning, when the options cannot be used. */
  configure(options: InitOptions): boolean;
  report(error: unknown, extra?: unknown): void;
  /** For errors without an error object. */
  reportDetails(details: ErrorDetails): void;
  /** One for each server and API key that was configured. */
  transports(): Iterable<Transport>;
}

export function createClient(platform: Platform): Client {
  const reported = new WeakSet<object>();
  const throttle = createThrottle();
  const transports = new Map<string, Transport>();
  let transport: Transport | undefined;
  let beforeSend: InitOptions["beforeSend"];
  let labels: Pick<DevPulseEvent, "environment" | "release"> = {};
  let busy = false;
  let warnedAboutHook = false;

  /** Returns false when this error object was already reported. Primitives have no identity to compare. */
  function markReported(error: unknown): boolean {
    if ((typeof error !== "object" && typeof error !== "function") || error === null) return true;
    if (reported.has(error)) return false;
    reported.add(error);
    return true;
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

  function send(details: ErrorDetails, extra?: unknown): void {
    const key = `${details.type}: ${details.message}`;
    if (!throttle.allows(key)) return;

    const context = platform.context();
    const payload = extra === undefined || extra === null ? undefined : toRecord(toJson(extra, platform.clean));
    const event = applyBeforeSend({
      ...details,
      ...context,
      ...labels,
      timestamp: new Date().toISOString(),
      payload: context.payload || payload ? { ...context.payload, ...payload } : undefined,
    });
    if (!event) return;
    throttle.count(key);

    // Not part of what beforeSend sees, because changing it would break the detection of repeated events.
    const id = createId();
    let body = JSON.stringify({ ...event, id });
    let bytes = byteLength(body);
    if (bytes > MAX_BODY_BYTES) {
      body = JSON.stringify({ ...event, id, stackTrace: event.stackTrace?.slice(0, 10_000), payload: undefined });
      bytes = byteLength(body);
    }
    transport?.send(body, bytes);
  }

  /** Drops the event when the hook fails, because it may have been about to remove something private. */
  function applyBeforeSend(event: DevPulseEvent): IngestEventInput | null {
    if (!beforeSend) return toContract(event, event.timestamp);
    let result: unknown;
    try {
      result = beforeSend(event);
      if (result === null) return null;
      const valid = toContract(result, event.timestamp);
      if (valid) return valid;
    } catch {
      // Treated like an unusable result.
    }
    if (typeof result === "object") Promise.resolve(result).catch(() => {});
    if (!warnedAboutHook) {
      warnedAboutHook = true;
      console.warn("[DevPulse] beforeSend threw or did not return an event or null. Such events are dropped.");
    }
    return null;
  }

  return {
    configure(options) {
      const { apiKey, endpoint } = options;
      if (!isText(apiKey) || !isText(endpoint)) {
        console.warn("[DevPulse] init needs an apiKey and an endpoint. Errors are not reported.");
        return false;
      }
      if (options.beforeSend !== undefined && typeof options.beforeSend !== "function") {
        console.warn("[DevPulse] beforeSend must be a function. Errors are not reported.");
        return false;
      }
      beforeSend = options.beforeSend;
      labels = { environment: readLabel(options, "environment"), release: readLabel(options, "release") };
      // Kept for a repeated init, together with the events that wait in it.
      const destination = JSON.stringify([endpoint, apiKey]);
      transport = transports.get(destination) ?? createTransport(apiKey, endpoint, markReported);
      transports.set(destination, transport);
      return true;
    },
    report(error, extra) {
      safely(() => {
        if (markReported(error)) send(describeError(error, platform.clean), extra);
      });
    },
    reportDetails(details) {
      safely(() => send(details));
    },
    transports: () => transports.values(),
  };
}

/** A label only describes the error, so a wrong one is left out and errors are still reported. */
function readLabel(options: InitOptions, name: "environment" | "release"): string | undefined {
  const value = read(options, name);
  if (typeof value === "string") return value;
  if (value !== undefined && value !== null) console.warn(`[DevPulse] ${name} must be a string. It is ignored.`);
  return undefined;
}

/** Copies the known fields, so that a careless hook does not lead to an event the server refuses. */
function toContract(event: unknown, originalTimestamp: string): IngestEventInput | null {
  if (typeof event !== "object" || event === null) return null;
  const text = (key: keyof DevPulseEvent, maxLength: number) => {
    const value = read(event, key);
    return typeof value === "string" ? value.slice(0, maxLength) : undefined;
  };
  const type = text("type", MAX_TYPE);
  const message = text("message", MAX_MESSAGE);
  if (type === undefined || message === undefined) return null;

  const time = new Date(text("timestamp", 100) ?? NaN);
  const payload = read(event, "payload");
  return {
    type,
    message,
    stackTrace: text("stackTrace", MAX_STACK),
    browser: text("browser", 500),
    url: text("url", 2_000),
    environment: text("environment", 100),
    release: text("release", 200),
    timestamp: Number.isNaN(time.getTime()) ? originalTimestamp : time.toISOString(),
    payload: payload === undefined || payload === null ? undefined : toRecord(toJsonUnchanged(payload)),
  };
}

function toRecord(json: Json): Record<string, Json> {
  return typeof json === "object" && json !== null && !Array.isArray(json) ? json : { value: json };
}

/** A random UUID. crypto.randomUUID is missing on pages without HTTPS. */
function createId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}
