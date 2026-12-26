import { liveMessageSchema } from "@devpulse/shared";

const RETRY_MS = 5_000;
const BATCH_MS = 1_000;

interface LiveHandlers {
  /** The ids of the issues that changed, at most once a second. */
  onChanges: (issueIds: string[]) => void;
  /** Changes may have been missed, so everything on screen should be reloaded. */
  onGap: () => void;
  onConnected: (connected: boolean) => void;
}

/** Listens to changes in a project until the returned function is called. */
export function connectLive(projectId: string, { onChanges, onGap, onConnected }: LiveHandlers): () => void {
  const changed = new Set<string>();
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let batch: ReturnType<typeof setTimeout> | undefined;
  let wasInterrupted = false;

  function flush() {
    batch = undefined;
    if (changed.size === 0) return;
    onChanges([...changed]);
    changed.clear();
    batch = setTimeout(flush, BATCH_MS);
  }

  function open() {
    source = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/stream`);
    source.onopen = () => {
      onConnected(true);
      if (wasInterrupted) onGap();
      wasInterrupted = false;
    };
    source.onmessage = (event: MessageEvent<string>) => {
      changed.add(liveMessageSchema.parse(JSON.parse(event.data)).issueId);
      // The first change shows at once. A flood of them is grouped.
      if (batch === undefined) flush();
    };
    source.onerror = () => {
      onConnected(false);
      wasInterrupted = true;
      // The browser reconnects by itself, except after an error response from the server.
      if (source?.readyState === EventSource.CLOSED) {
        onGap();
        retry = setTimeout(open, RETRY_MS);
      }
    };
  }

  function close() {
    source?.close();
    clearTimeout(retry);
    clearTimeout(batch);
    batch = undefined;
  }

  // Browsers allow only a few open connections per site, so hidden tabs give theirs up.
  function onVisibilityChange() {
    close();
    if (document.visibilityState === "hidden") wasInterrupted = true;
    else open();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  if (document.visibilityState === "hidden") wasInterrupted = true;
  else open();

  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    close();
  };
}
