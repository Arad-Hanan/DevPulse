const WINDOW_MS = 60_000;
const MAX_IDENTICAL = 20;
const MAX_TOTAL = 60;

/** Keeps an error that repeats in a loop from using up the project's quota and the visitor's network. */
export function createThrottle(): (key: string) => boolean {
  let windowStart = -Infinity;
  let total = 0;
  const counts = new Map<string, number>();

  return function allow(key) {
    const now = performance.now();
    if (now - windowStart >= WINDOW_MS) {
      windowStart = now;
      total = 0;
      counts.clear();
    }
    const count = counts.get(key) ?? 0;
    if (total >= MAX_TOTAL || count >= MAX_IDENTICAL) return false;
    total += 1;
    counts.set(key, count + 1);
    return true;
  };
}
