/** Browsers reject keepalive requests once the bodies in flight pass 64 KB together. */
const MAX_KEEPALIVE_BYTES = 60_000;
const MAX_IN_FLIGHT = 30;
const MIN_PAUSE_MS = 5_000;

export interface Transport {
  send(body: string, bytes: number): Promise<void>;
}

export function createTransport(
  apiKey: string,
  endpoint: string,
  onFailure: (error: unknown) => void,
): Transport {
  const url = `${endpoint.replace(/\/+$/, "")}/api/ingest/events`;
  // Taken once, so a wrapper the app installs later does not see the SDK's requests.
  const fetch = window.fetch;
  let inFlight = 0;
  let keepaliveBytes = 0;
  let pausedUntil = 0;

  return {
    async send(body, bytes) {
      if (inFlight >= MAX_IN_FLIGHT || performance.now() < pausedUntil) return;

      const keepalive = keepaliveBytes + bytes <= MAX_KEEPALIVE_BYTES;
      const startedAt = performance.now();
      inFlight += 1;
      if (keepalive) keepaliveBytes += bytes;
      try {
        const response = await fetch.call(window, url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": apiKey },
          body,
          keepalive,
          credentials: "omit",
          // The Referer header could otherwise carry the page's query string.
          referrerPolicy: "no-referrer",
        });
        if (response?.ok === false) pause(startedAt);
      } catch (error) {
        pause(startedAt);
        onFailure(error);
      } finally {
        inFlight -= 1;
        if (keepalive) keepaliveBytes -= bytes;
      }
    },
  };

  // Also ends the loop where the app's own fetch wrapper reports every failed request to this SDK.
  // That report is sent before the pause starts, so the pause must outlast a request that fails as slowly.
  function pause(startedAt: number) {
    const now = performance.now();
    pausedUntil = now + Math.max(MIN_PAUSE_MS, 2 * (now - startedAt));
  }
}
