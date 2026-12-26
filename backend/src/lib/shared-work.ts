interface WaitingWork {
  start: () => void;
  result: Promise<unknown>;
}

/**
 * Limits how many slow jobs run at once. Work with the same key runs one at a time, and everyone who asks while it
 * waits gets the same result. A job that has already started is not shared, because it may have missed newer data.
 */
export function createSharedWork(maxAtOnce: number) {
  const waiting = new Map<string, WaitingWork>();
  const running = new Set<string>();

  function startNext() {
    for (const [key, { start }] of waiting) {
      if (running.size >= maxAtOnce) return;
      if (running.has(key)) continue;
      waiting.delete(key);
      running.add(key);
      start();
    }
  }

  /** The key must name everything that the result depends on. */
  return function share<T>(key: string, work: () => Promise<T>): Promise<T> {
    const same = waiting.get(key);
    if (same) return same.result as Promise<T>;

    const { promise: turn, resolve: start } = Promise.withResolvers<void>();
    const result = turn.then(work).finally(() => {
      running.delete(key);
      startNext();
    });
    waiting.set(key, { start, result });
    startNext();
    return result;
  };
}
