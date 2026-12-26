import { read, stripUrlQueries, toJson } from "./json.js";

const MAX_MESSAGE = 2_000;
const MAX_STACK = 50_000;
const MAX_CAUSES = 5;

export interface ErrorDetails {
  type: string;
  message: string;
  stackTrace?: string;
}

/** Describes anything that can be thrown, including values that are not errors. */
export function describeError(thrown: unknown): ErrorDetails {
  const details = describeOne(thrown);
  const stackTrace = `${details.stackTrace ?? ""}${describeCauses(thrown)}`.slice(0, MAX_STACK);
  return { ...details, stackTrace: stackTrace || undefined };
}

/** For uncaught errors where the browser gives no error object, such as "Script error." from another origin. */
export function describeErrorEvent(event: ErrorEvent): ErrorDetails {
  // Without a real position the browser names the page itself, which would split one error by page address.
  const hasSource = event.filename && event.lineno > 0 && withoutQuery(event.filename) !== withoutQuery(location.href);
  return {
    type: "Error",
    message: (event.message || "Unknown error").slice(0, MAX_MESSAGE),
    stackTrace: hasSource
      ? stripUrlQueries(`at ${event.filename}:${event.lineno}:${event.colno}`).slice(0, MAX_STACK)
      : undefined,
  };
}

const withoutQuery = (url: string) => url.split(/[?#]/)[0];

function describeOne(thrown: unknown): ErrorDetails {
  if (typeof thrown === "string") return { type: "Error", message: thrown.slice(0, MAX_MESSAGE) };

  const isObject = typeof thrown === "object" && thrown !== null;
  const message = isObject ? read(thrown, "message") : undefined;
  if (!isObject || typeof message !== "string") {
    return { type: "Error", message: `Non-error thrown: ${JSON.stringify(toJson(thrown))}`.slice(0, MAX_MESSAGE) };
  }

  const name = read(thrown, "name");
  const stack = read(thrown, "stack");
  const shortMessage = message.slice(0, MAX_MESSAGE);
  return {
    type: typeof name === "string" && name ? name.slice(0, 200) : "Error",
    message: shortMessage || "(no message)",
    // Chrome repeats the message in the stack, where a huge one would push out the frames.
    stackTrace:
      typeof stack === "string"
        ? stripUrlQueries(stack.replace(message, () => shortMessage).slice(0, MAX_STACK))
        : undefined,
  };
}

function describeCauses(thrown: unknown): string {
  let text = "";
  let current = thrown;
  for (let count = 0; count < MAX_CAUSES; count++) {
    if (typeof current !== "object" || current === null) break;
    current = read(current, "cause");
    if (current === undefined || current === null) break;
    const { type, message, stackTrace = "" } = describeOne(current);
    const heading = `${type}: ${message}`;
    text += `\nCaused by: ${stackTrace.startsWith(type) ? stackTrace : `${heading}\n${stackTrace}`.trimEnd()}`;
  }
  return text;
}
