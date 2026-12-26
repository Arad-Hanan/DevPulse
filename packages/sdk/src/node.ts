import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { writeSync } from "node:fs";
import { inspect } from "node:util";
import { createClient, type InitOptions } from "./client.js";
import { installHandlers } from "./handlers.js";
import { hideUserNames, scrubUrls } from "./scrub.js";
import { ingestUrl } from "./transport.js";

export type { DevPulseEvent, InitOptions } from "./client.js";

const DEFAULT_FLUSH_MS = 2_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const REQUEST_SENT = "undici:client:sendHeaders";

const runtime = `Node.js ${process.version} (${process.platform}, ${process.arch})`;
const client = createClient({
  clean: (text) => hideUserNames(scrubUrls(text)),
  context: () => ({ payload: { runtime } }),
});
const ingestUrls = new Set<string>();
let appHandlesError = false;
let ending = false;

/** Starts reporting uncaught exceptions and unhandled promise rejections. Calling it again replaces the options. */
export function init(options: InitOptions): void {
  try {
    if (!client.configure(options)) return;
    const url = ingestUrl(options.endpoint);
    if (URL.canParse(url)) ingestUrls.add(new URL(url).href);
    installHandlers("node", addHandlers, removeHandlers);
  } catch {
    // The SDK must never break the app.
  }
}

/** Reports a caught error. `extra` is stored with the event. */
export function captureException(error: unknown, extra?: Record<string, unknown>): void {
  client.report(error, extra);
}

/** Waits until all events are delivered, but at most `timeoutMs`. Never rejects. */
export async function flush(timeoutMs: number = DEFAULT_FLUSH_MS): Promise<void> {
  const timeout = Number.isNaN(Number(timeoutMs)) ? DEFAULT_FLUSH_MS : Math.min(Math.max(timeoutMs, 0), MAX_TIMER_MS);
  await Promise.all(Array.from(client.transports(), (transport) => transport.flush(timeout)));
}

function addHandlers(): void {
  process.on("uncaughtExceptionMonitor", onUncaughtMonitor);
  process.on("uncaughtException", onUncaught);
  subscribe(REQUEST_SENT, onRequestSent);
}

function removeHandlers(): void {
  process.off("uncaughtExceptionMonitor", onUncaughtMonitor);
  process.off("uncaughtException", onUncaught);
  unsubscribe(REQUEST_SENT, onRequestSent);
}

/**
 * Runs before every uncaughtException handler. By default, Node.js also raises unhandled rejections this way.
 * An unhandledRejection handler would not do, because its mere presence keeps the process from ending.
 */
function onUncaughtMonitor(error: unknown): void {
  // Without the SDK the process would be gone by now, so what follows is not a problem of the app.
  if (ending) return;
  // Asked here because a handler added with `once` is already gone when onUncaught runs.
  appHandlesError = process.listeners("uncaughtException").some((listener) => listener !== onUncaught);
  client.report(error);
}

function onUncaught(error: unknown): void {
  if (ending || appHandlesError) return;
  ending = true;
  /** The app may call process.exit() during the wait, which must not make the crash look like a success. */
  const onExit = () => {
    process.exitCode = 1;
    try {
      writeSync(2, `Uncaught ${inspect(error)}\n`);
    } catch {
      // Nobody is reading the output.
    }
  };
  process.prependListener("exit", onExit);
  void flush().then(() => {
    // Raising the error again without the SDK's handlers lets Node.js print it and exit in its own way.
    // Not as a rejection, because some --unhandled-rejections modes would only warn about it.
    setImmediate(() => {
      // Removed only now, or another error could get in between and be printed instead.
      removeHandlers();
      process.off("exit", onExit);
      // Other monitors have seen this error already.
      process.removeAllListeners("uncaughtExceptionMonitor");
      throw error; // The app's own error, raised again by the DevPulse SDK after reporting it.
    });
  });
}

/** An open request would keep the process alive until the server answers. */
function onRequestSent(message: unknown): void {
  const { request, socket } = message as {
    request: { origin: string | URL; path: string };
    socket?: { unref?: () => void };
  };
  try {
    if (ingestUrls.has(new URL(request.path, request.origin).href)) socket?.unref?.();
  } catch {
    // This sees every request of the app. One with an unusual address is not the SDK's.
  }
}
