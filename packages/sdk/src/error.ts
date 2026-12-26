import { read, stripUrlQueries, toJson } from "./json.js";
import { cleanAndCut } from "./scrub.js";

export const MAX_TYPE = 200;
export const MAX_MESSAGE = 2_000;
export const MAX_STACK = 50_000;
const MAX_CAUSES = 5;

type Clean = (text: string) => string;

export interface ErrorDetails {
  type: string;
  message: string;
  stackTrace?: string;
}

/** Describes anything that can be thrown, including values that are not errors. */
export function describeError(thrown: unknown, clean: Clean): ErrorDetails {
  const details = describeOne(thrown, clean);
  const stackTrace = `${details.stackTrace ?? ""}${describeCauses(thrown, clean)}`.slice(0, MAX_STACK);
  return { ...details, stackTrace: stackTrace || undefined };
}

function describeOne(thrown: unknown, clean: Clean): ErrorDetails {
  if (typeof thrown === "string") return { type: "Error", message: cleanAndCut(thrown, MAX_MESSAGE, clean) };

  const isObject = typeof thrown === "object" && thrown !== null;
  const message = isObject ? read(thrown, "message") : undefined;
  if (!isObject || typeof message !== "string") {
    return { type: "Error", message: `Non-error thrown: ${JSON.stringify(toJson(thrown, clean))}`.slice(0, MAX_MESSAGE) };
  }

  const name = read(thrown, "name");
  const stack = read(thrown, "stack");
  const shortMessage = cleanAndCut(message, MAX_MESSAGE, clean);
  return {
    type: typeof name === "string" && name ? name.slice(0, MAX_TYPE) : "Error",
    message: shortMessage || "(no message)",
    // Chrome repeats the message in the stack, where a huge one would push out the frames.
    stackTrace:
      typeof stack === "string"
        ? cleanAndCut(stack.replace(message, () => shortMessage), MAX_STACK, (text) => clean(stripUrlQueries(text)))
        : undefined,
  };
}

function describeCauses(thrown: unknown, clean: Clean): string {
  let text = "";
  let current = thrown;
  for (let count = 0; count < MAX_CAUSES; count++) {
    if (typeof current !== "object" || current === null) break;
    current = read(current, "cause");
    if (current === undefined || current === null) break;
    const { type, message, stackTrace = "" } = describeOne(current, clean);
    const heading = `${type}: ${message}`;
    text += `\nCaused by: ${stackTrace.startsWith(type) ? stackTrace : `${heading}\n${stackTrace}`.trimEnd()}`;
  }
  return text;
}
