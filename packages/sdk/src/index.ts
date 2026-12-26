import { createClient, type InitOptions } from "./client.js";
import { MAX_MESSAGE, MAX_STACK, type ErrorDetails } from "./error.js";
import { installHandlers } from "./handlers.js";
import { stripUrlQueries } from "./json.js";
import { cleanAndCut, scrubUrls } from "./scrub.js";

export type { DevPulseEvent, InitOptions } from "./client.js";

const client = createClient({
  clean: scrubUrls,
  context: () => ({ browser: navigator.userAgent, url: scrubUrls(withoutQuery(location.href)) }),
});

/** Starts reporting uncaught errors and unhandled promise rejections. Calling it again replaces the options. */
export function init(options: InitOptions): void {
  try {
    if (typeof window === "undefined") return;
    if (client.configure(options)) installHandlers("browser", addHandlers, removeHandlers);
  } catch {
    // The SDK must never break the app.
  }
}

/** Reports a caught error. `extra` is stored with the event. */
export function captureException(error: unknown, extra?: Record<string, unknown>): void {
  client.report(error, extra);
}

function addHandlers(): void {
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);
  window.addEventListener("pagehide", sendBeforePageEnds);
  document.addEventListener("visibilitychange", onVisibilityChange);
}

function removeHandlers(): void {
  window.removeEventListener("error", onError);
  window.removeEventListener("unhandledrejection", onUnhandledRejection);
  window.removeEventListener("pagehide", sendBeforePageEnds);
  document.removeEventListener("visibilitychange", onVisibilityChange);
}

function onError(event: ErrorEvent): void {
  if (!(event instanceof ErrorEvent)) return;
  // A harmless notice from the browser, not an error in the app.
  if (event.message.startsWith("ResizeObserver loop")) return;
  if (event.error === undefined || event.error === null) client.reportDetails(describeErrorEvent(event));
  else client.report(event.error);
}

function onUnhandledRejection(event: PromiseRejectionEvent): void {
  client.report(event.reason);
}

/** On phones, a hidden page is often ended without any further event. */
function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") sendBeforePageEnds();
}

function sendBeforePageEnds(): void {
  for (const transport of client.transports()) transport.sendBeforePageEnds();
}

/** For uncaught errors where the browser gives no error object, such as "Script error." from another origin. */
function describeErrorEvent(event: ErrorEvent): ErrorDetails {
  // Without a real position the browser names the page itself, which would split one error by page address.
  const hasSource = event.filename && event.lineno > 0 && withoutQuery(event.filename) !== withoutQuery(location.href);
  return {
    type: "Error",
    message: cleanAndCut(event.message || "Unknown error", MAX_MESSAGE, scrubUrls),
    stackTrace: hasSource
      ? scrubUrls(stripUrlQueries(`at ${event.filename}:${event.lineno}:${event.colno}`)).slice(0, MAX_STACK)
      : undefined,
  };
}

function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/s, "");
}
