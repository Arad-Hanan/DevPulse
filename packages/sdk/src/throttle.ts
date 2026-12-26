const WINDOW_MS = 60_000;
const MAX_IDENTICAL = 20;
const MAX_TOTAL = 60;

export interface Throttle {
  allows(key: string): boolean;
  /** Separate from `allows`, so that an error which beforeSend drops does not use up the limit. */
  count(key: string): void;
}

/** Keeps an error that repeats in a loop from using up the project's quota and the visitor's network. */
export function createThrottle(): Throttle {
  let windowStart = -Infinity;
  let total = 0;
  const counts = new Map<string, number>();

  return {
    allows(key) {
      const now = performance.now();
      if (now - windowStart >= WINDOW_MS) {
        windowStart = now;
        total = 0;
        counts.clear();
      }
      return total < MAX_TOTAL && (counts.get(key) ?? 0) < MAX_IDENTICAL;
    },
    count(key) {
      total += 1;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
  };
}
