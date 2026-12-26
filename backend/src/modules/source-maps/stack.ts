/** A line of a stack trace that points at a position in a file. */
export interface Frame {
  /** URL or path of the file, as reported. */
  file: string;
  line: number;
  column: number;
  functionName: string;
  /** Writes the line for another position, in the format of the same browser. */
  write(functionName: string, location: string): string;
}

// Stacks come from strangers. Short lines keep every regular expression below cheap.
const MAX_LINE_LENGTH = 1_000;

export function parseFrame(text: string): Frame | null {
  if (text.length > MAX_LINE_LENGTH) return null;
  const position = /:(\d{1,9}):(\d{1,9})(\)?)\s*$/.exec(text);
  if (!position) return null;
  const numbers = { line: Number(position[1]), column: Number(position[2]) };
  const rest = text.slice(0, position.index);

  // Chrome and Node.js: `at name (file:1:2)` or `at file:1:2`.
  const start = /^\s*at (?:async )?/.exec(rest)?.[0];
  if (start !== undefined) {
    const call = rest.slice(start.length);
    const nameEnd = position[3] ? call.indexOf(" (") : -1;
    const file = nameEnd === -1 ? call : call.slice(nameEnd + 2);
    // Code from `eval` has no file of its own.
    if (!file || file.startsWith("eval at ")) return null;
    return {
      ...numbers,
      file,
      functionName: nameEnd === -1 ? "" : call.slice(0, nameEnd),
      write: (name, location) => start + (name ? `${name} (${location})` : location),
    };
  }

  // Firefox and Safari: `name@file:1:2`, or only `file:1:2` for a function without a name in Safari.
  if (position[3]) return null;
  const at = rest.indexOf("@");
  // The first @ can also be part of the URL, as in /node_modules/@scope/.
  const hasName = at !== -1 && !rest.slice(0, at).includes("://");
  const file = rest.slice(hasName ? at + 1 : 0);
  // With a space it is a sentence with an address, or Firefox's `file line 5 > eval`.
  if (!/^[a-z][a-z0-9+.-]{0,30}:\/\/\S+$/i.test(file)) return null;
  return {
    ...numbers,
    file,
    functionName: hasName ? rest.slice(0, at) : "",
    write: (name, location) => (name || hasName ? `${name}@${location}` : location),
  };
}

/** The part of a URL or path that can be compared with uploaded names, without the server and with forward slashes. */
export function filePath(file: string): string {
  const url = /^(?:blob:)?[a-z][a-z0-9+.-]+:\/\/[^/?#]*/i.exec(file)?.[0];
  if (url === undefined) return file.replaceAll("\\", "/");
  const path = file.slice(url.length).replace(/[?#].*$/, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Minified code has very long lines or a build hash in its address. Installed packages do not count. */
export function looksMinified({ file, column }: Frame): boolean {
  if (/node_modules|^node:/.test(file)) return false;
  return column > 200 || /^https?:.*[-.](?:min|(?=[\w-]*[A-Z\d])[\w-]{8,})\.[cm]?js(?:$|\?)/.test(file);
}
