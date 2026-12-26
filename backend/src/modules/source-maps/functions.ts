/** A function in a source file: its first and last line, counted from 0, and its name if it has one. */
export type FunctionLines = [start: number, end: number, name: string | null];

interface Block {
  indent: number;
  start: number;
  name: string | null;
  kind: "class" | "function" | "maybe";
}

// Source maps come from strangers. Short lines keep every regular expression below cheap.
const MAX_LINE_LENGTH = 300;

const MODIFIERS = /^(?:(?:export|default|declare|public|private|protected|static|override|readonly|async|abstract|get|set)\s+)+/;
const CLASS = /^(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?class\s+([\w$]+)/;
const DECLARED = /^function\b\s*\*?\s*([\w$]+)/;
/** `name = (`, `name: (`, `name = x =>` or `name = function`, also inside the usual React wrappers. */
const ASSIGNED =
  /^(?:(?:const|let|var)\s+)?(?:[\w$]+\.)*(#?[\w$]+)\s*(?::[^=]+)?[=:]\s*(?:(?:\w+\.)?(?:memo|forwardRef|useCallback)\()?(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)/;
const NAMELESS = /(?:=>|\bfunction\b\s*\*?\s*[\w$]*\s*\([^()]*\))\s*[{(]?$/;
const METHOD = /^\*?(#?[\w$]+)\s*(?:<[^>]*>)?\(/;
const KEYWORD = /^(?:if|for|while|switch|catch|with|return|await|super|function|typeof|new)$/;
/** `) {`, `): Type {` or `) =>` */
const SIGNATURE_END = /\)(?:\s*:\s*[^=]+)?\s*(?:=>.*|\{(?:.*\})?)$/;

/**
 * Finds the functions of a source file by their usual spelling and the indentation, which is right for formatted code.
 * Source maps do not say in which function a position is, and a real parser would have to know every language.
 */
export function findFunctions(source: string): FunctionLines[] {
  const functions: FunctionLines[] = [];
  const open: Block[] = [];
  const close = (end: number) => {
    const { kind, start, name } = open.pop()!;
    if (kind === "function") functions.push([start, end, name]);
  };

  const lines = source.split("\n");
  for (const [number, line] of lines.entries()) {
    const text = line.trim().replace(/\s+/g, " ");
    if (!text || /^(?:\/[/*]|\*[ /]|\*$)/.test(text)) continue;
    const indent = line.length - line.trimStart().length;
    const cut = text.slice(-MAX_LINE_LENGTH);

    let continues = false;
    while (open.length > 0 && !continues && open.at(-1)!.indent >= indent) {
      const block = open.at(-1)!;
      if (block.indent > indent || !/^[)}\]{]/.test(text)) {
        close(number - 1);
      } else if (text === "{" || SIGNATURE_END.test(cut)) {
        // The end of parameters that take several lines. The body follows.
        if (block.kind === "maybe") block.kind = "function";
        continues = true;
      } else {
        close(number);
      }
    }
    if (continues || text.length > MAX_LINE_LENGTH) continue;

    const block = readBlock(text.replace(/^[)}\],;\s]+/, ""), open.at(-1));
    if (block) open.push({ ...block, indent, start: number });
  }
  while (open.length > 0) close(lines.length - 1);
  return functions;
}

function readBlock(line: string, parent: Block | undefined): Pick<Block, "kind" | "name"> | null {
  const text = line.replace(MODIFIERS, "");
  const className = CLASS.exec(text)?.[1];
  if (className) return { kind: "class", name: className };
  const declared = DECLARED.exec(text)?.[1];
  if (declared) return { kind: "function", name: declared };

  const member = (name: string) => {
    if (parent?.kind !== "class") return name;
    return name === "constructor" ? `new ${parent.name}` : `${parent.name}.${name}`;
  };
  const endsOpen = /[({,]$/.test(text);
  const assigned = ASSIGNED.exec(text)?.[1];
  if (assigned && /=>|\bfunction\b/.test(text)) return { kind: "function", name: member(assigned) };
  if (assigned && endsOpen) return { kind: "maybe", name: member(assigned) };
  if (NAMELESS.test(text)) return { kind: "function", name: null };

  const method = METHOD.exec(text)?.[1];
  if (!method || KEYWORD.test(method)) return null;
  if (SIGNATURE_END.test(text)) return { kind: "function", name: member(method) };
  return endsOpen ? { kind: "maybe", name: member(method) } : null;
}

/** The name of the innermost function at a line, null when it has none, and undefined outside of functions. */
export function functionAt(functions: FunctionLines[], line: number): string | null | undefined {
  let found: FunctionLines | undefined;
  for (const each of functions) if (each[0] <= line && line <= each[1] && (!found || each[0] >= found[0])) found = each;
  return found?.[2];
}
