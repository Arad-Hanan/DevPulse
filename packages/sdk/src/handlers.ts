/**
 * Adds global handlers once. Hot reload can load this package a second time, and that copy knows nothing of the
 * first one's variables. So the function that removes the current handlers is kept in a global place.
 */
export function installHandlers(name: string, add: () => void, remove: () => void): void {
  const key = Symbol.for(`@devpulse/sdk/${name}`);
  const globals = globalThis as { [key: symbol]: (() => void) | undefined };
  if (globals[key] === remove) return;
  globals[key]?.();
  add();
  globals[key] = remove;
}
