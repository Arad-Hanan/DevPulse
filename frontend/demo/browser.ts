import type { createDemoServer } from "./server.js";

const ANSWER_MS = 60;

/** Puts the demo server in the place of the network. */
export function connectToPage(server: ReturnType<typeof createDemoServer>): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return realFetch(request);
    const body: unknown = request.body ? await request.json() : undefined;
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    return server.respond(request.method, url, body);
  };

  /** The part of EventSource that the dashboard uses. */
  class DemoEventSource {
    static readonly CLOSED = 2;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    readonly close: () => void;

    constructor(address: string) {
      const projectId = decodeURIComponent(address.split("/")[3]!);
      const stop = server.listen(projectId, (message) => this.onmessage?.({ data: JSON.stringify(message) }));
      const opened = setTimeout(() => this.onopen?.(), ANSWER_MS);
      this.close = () => {
        this.readyState = DemoEventSource.CLOSED;
        clearTimeout(opened);
        stop();
      };
    }
  }
  window.EventSource = DemoEventSource as unknown as typeof EventSource;
}
