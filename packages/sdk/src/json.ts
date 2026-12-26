const MAX_DEPTH = 8;
const MAX_CHARACTERS = 30_000;

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Reads a property that may be a throwing getter. */
export function read(source: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(source, key);
  } catch {
    return undefined;
  }
}

/** Query strings and fragments can hold tokens, and stack frames of inline scripts contain the page URL. */
export function stripUrlQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#]+)[?#]\S*?(?=(?::\d+){0,2}\)?(?:\s|$))/g, "$1");
}

/** Copies any value into plain JSON of limited size. Never throws. */
export function toJson(input: unknown): Json {
  const ancestors = new Set<object>();
  let remaining = MAX_CHARACTERS;

  function cut(text: string): string {
    const kept = text.length > remaining ? `${text.slice(0, Math.max(remaining, 0))}[Truncated]` : text;
    remaining -= kept.length;
    return kept;
  }

  function convert(value: unknown): Json {
    if (typeof value === "string") return cut(value);
    remaining -= 5;
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
    if (typeof value === "function") return "[Function]";
    if (typeof value !== "object") return cut(String(value));

    if (ancestors.has(value)) return "[Circular]";
    if (ancestors.size >= MAX_DEPTH) return "[Truncated]";
    ancestors.add(value);
    try {
      return convertObject(value);
    } catch {
      return "[Unreadable]";
    } finally {
      ancestors.delete(value);
    }
  }

  function convertObject(value: object): Json {
    // Before toJSON, because HTTP client errors use it to expose request headers.
    if (value instanceof Error) {
      const stack = read(value, "stack");
      return {
        name: convert(read(value, "name")),
        message: convert(read(value, "message")),
        stack: typeof stack === "string" ? cut(stripUrlQueries(stack.slice(0, MAX_CHARACTERS))) : null,
      };
    }
    if (Array.isArray(value)) {
      const items: Json[] = [];
      for (let index = 0; index < value.length; index++) {
        if (remaining <= 0) {
          items.push("[Truncated]");
          break;
        }
        items.push(convert(read(value, index)));
      }
      return items;
    }
    if (typeof read(value, "toJSON") === "function") return convert((value as { toJSON(): unknown }).toJSON());

    // DOM nodes, Map, Window and similar: their contents are either invisible to Object.keys or page content.
    const tag = Object.prototype.toString.call(value);
    if (tag !== "[object Object]") return cut(tag);

    const entries: [string, Json][] = [];
    for (const key of Object.keys(value)) {
      if (remaining <= 0) {
        entries.push(["[Truncated]", true]);
        break;
      }
      let item: unknown;
      try {
        item = Reflect.get(value, key);
      } catch {
        item = "[Unreadable]";
      }
      if (item !== undefined) entries.push([cut(key), convert(item)]);
    }
    return Object.fromEntries(entries);
  }

  return convert(input);
}
