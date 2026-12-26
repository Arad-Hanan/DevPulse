/** Browsers reject keepalive requests once the bodies in flight pass 64 KB together. */
const MAX_KEEPALIVE_BYTES = 60_000;
const MAX_IN_FLIGHT = 30;
const MAX_PENDING = 60;
const MAX_PENDING_BYTES = 2_000_000;
const MAX_ATTEMPTS = 8;
const REQUEST_TIMEOUT_MS = 30_000;
const MIN_PAUSE_MS = 5_000;
const MAX_PAUSE_MS = 60_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

interface PendingEvent {
  body: string;
  bytes: number;
  attempts: number;
  sending: boolean;
}

export interface Transport {
  send(body: string, bytes: number): void;
  /** Tries to deliver everything now. Resolves when that is done, cannot succeed in time, or the time is up. */
  flush(timeoutMs: number): Promise<void>;
  /** One more attempt for waiting events, with requests that outlive the page. */
  sendBeforePageEnds(): void;
}

export function ingestUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, "")}/api/ingest/events`;
}

export function createTransport(
  apiKey: string,
  endpoint: string,
  onNetworkError: (error: unknown) => void,
): Transport {
  const url = ingestUrl(endpoint);
  // Taken once, so a wrapper the app installs later does not see the SDK's requests.
  const fetch = globalThis.fetch;
  /** Oldest first. Includes the events that are being sent. */
  const pending: PendingEvent[] = [];
  const flushes = new Set<() => void>();
  let pendingBytes = 0;
  let inFlight = 0;
  let keepaliveBytes = 0;
  let failures = 0;
  let lastFailureAt = -Infinity;
  let pausedUntil = 0;
  /** Unlike the SDK's own pause, a wait that the server asked for is never cut short. */
  let serverPauseUntil = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let warnedAboutRedirect = false;

  function sendWaiting(isFlush = false): void {
    clearTimeout(retryTimer);
    const pause = pausedUntil - performance.now();
    if (pause > 0) {
      if (pending.length > 0) retryTimer = startBackgroundTimer(() => sendWaiting(), pause);
      return;
    }
    // After a failure, a single event finds out whether the server is back.
    const limit = failures > 0 ? 1 : MAX_IN_FLIGHT;
    for (const event of pending) {
      if (inFlight >= limit) return;
      if (!event.sending) {
        // Flushes are not counted, or a few of them during a short outage would use up all attempts.
        if (!isFlush) event.attempts += 1;
        void attempt(event);
      }
    }
  }

  async function attempt(event: PendingEvent): Promise<void> {
    const startedAt = performance.now();
    const keepalive = keepaliveBytes + event.bytes <= MAX_KEEPALIVE_BYTES;
    const abort = new AbortController();
    const timeout = startBackgroundTimer(() => abort.abort(), REQUEST_TIMEOUT_MS);
    let retry = false;
    event.sending = true;
    inFlight += 1;
    if (keepalive) keepaliveBytes += event.bytes;
    try {
      const response = await fetch.call(globalThis, url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey },
        body: event.body,
        keepalive,
        credentials: "omit",
        // The Referer header could otherwise carry the page's query string.
        referrerPolicy: "no-referrer",
        signal: abort.signal,
      });
      // After most redirects, fetch asks the new address with GET and without the event.
      const lost = response.redirected && response.status !== 202;
      if (lost && !warnedAboutRedirect) {
        warnedAboutRedirect = true;
        console.warn("[DevPulse] The endpoint redirects, so errors may be lost. Use the address that it redirects to.");
      }
      if (response.ok && !lost) {
        onSuccess(startedAt);
      } else {
        retry = response.status === 429 || response.status >= 500;
        onFailure(startedAt, retry ? parseRetryAfter(response.headers?.get("retry-after")) : 0);
      }
    } catch (error) {
      retry = true;
      onFailure(startedAt, 0);
      onNetworkError(error);
    } finally {
      clearTimeout(timeout);
      event.sending = false;
      inFlight -= 1;
      if (keepalive) keepaliveBytes -= event.bytes;
      if (!retry || event.attempts >= MAX_ATTEMPTS) remove(event);
      sendWaiting();
      for (const check of flushes) check();
    }
  }

  // Requests that were already on their way when another one failed say nothing new about the server.
  function onSuccess(startedAt: number): void {
    if (startedAt <= lastFailureAt) return;
    failures = 0;
    pausedUntil = 0;
  }

  // Refused events cause a pause as well. It slows down the loop where the app's own fetch wrapper
  // reports every failed request to this SDK, which then fails again.
  function onFailure(startedAt: number, retryAfterMs: number): void {
    const now = performance.now();
    if (startedAt > lastFailureAt) failures += 1;
    lastFailureAt = now;
    const pause = Math.min(MIN_PAUSE_MS * 2 ** (failures - 1), MAX_PAUSE_MS) * (1 + Math.random() / 2);
    serverPauseUntil = Math.max(serverPauseUntil, now + retryAfterMs);
    pausedUntil = Math.max(pausedUntil, serverPauseUntil, now + pause);
  }

  function remove(event: PendingEvent): void {
    pending.splice(pending.indexOf(event), 1);
    pendingBytes -= event.bytes;
  }

  return {
    send(body, bytes) {
      if (pending.length >= MAX_PENDING || pendingBytes + bytes > MAX_PENDING_BYTES) return;
      pending.push({ body, bytes, attempts: 0, sending: false });
      pendingBytes += bytes;
      sendWaiting();
    },

    flush(timeoutMs) {
      const deadline = performance.now() + timeoutMs;
      pausedUntil = serverPauseUntil;
      sendWaiting(true);
      return new Promise((resolve) => {
        // Not a background timer: it is what keeps a Node.js process alive during the flush.
        const timer = setTimeout(finish, timeoutMs);
        flushes.add(check);
        check();

        function check() {
          if (pending.length === 0 || (inFlight === 0 && pausedUntil > deadline)) finish();
        }
        function finish() {
          clearTimeout(timer);
          flushes.delete(check);
          resolve();
        }
      });
    },

    sendBeforePageEnds() {
      if (performance.now() < serverPauseUntil) return;
      for (const event of pending) {
        const fits = inFlight < MAX_IN_FLIGHT && keepaliveBytes + event.bytes <= MAX_KEEPALIVE_BYTES;
        // Not counted as an attempt, or switching tabs a few times would use them all up.
        if (!event.sending && fits) void attempt(event);
      }
    },
  };
}

/** A timer that does not keep a Node.js process alive. In browsers it is an ordinary one. */
function startBackgroundTimer(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
  const timer = setTimeout(callback, delay);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/** The header holds seconds or a date. */
function parseRetryAfter(header: string | null | undefined): number {
  if (!header) return 0;
  const seconds = Number(header);
  const delay = Number.isNaN(seconds) ? Date.parse(header) - Date.now() : seconds * 1_000;
  return Math.min(Math.max(delay || 0, 0), MAX_RETRY_AFTER_MS);
}
