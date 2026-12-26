import { describe, expect, it } from "vitest";
import { findFunctions, functionAt } from "../src/modules/source-maps/functions.js";

/** The function at the line that contains `// here`. */
function here(code: string) {
  const line = code.split("\n").findIndex((text) => text.includes("// here"));
  return functionAt(findFunctions(code), line);
}

describe("functionAt", () => {
  it.each([
    ["a function", "export async function pay(cart) {\n  go(); // here\n}", "pay"],
    ["a generator", "function* items() {\n  yield 1; // here\n}", "items"],
    ["an arrow function", "const pay = async (cart: Cart): Promise<void> => {\n  go(); // here\n};", "pay"],
    ["one line", "const pay = (cart) => cart.items.map(sum); // here", "pay"],
    ["a function in a variable with a type", "const pay: Handler = function (cart) {\n  go(); // here\n};", "pay"],
    ["a property", "const api = {\n  pay: (cart) => {\n    go(); // here\n  },\n};", "pay"],
    ["a method of an object", "const api = {\n  async pay(cart) {\n    go(); // here\n  },\n};", "pay"],
    ["a method of a class", "export class Cart<T> extends Base {\n  private async pay(a: T): Promise<void> {\n    go(); // here\n  }\n}", "Cart.pay"],
    ["a constructor", "class Cart {\n  constructor(private items: Item[]) {\n    go(); // here\n  }\n}", "new Cart"],
    ["an arrow function of a class", "class Cart {\n  pay = () => {\n    go(); // here\n  };\n}", "Cart.pay"],
    ["parameters on several lines", "function pay(\n  cart,\n  user,\n) {\n  go(); // here\n}", "pay"],
    ["an arrow function with parameters on several lines", "const pay = (\n  cart: Cart,\n): void => {\n  go(); // here\n};", "pay"],
    ["a method with parameters on several lines", "class Cart {\n  pay(\n    user: User,\n  ): void {\n    go(); // here\n  }\n}", "Cart.pay"],
    ["a React component", "export const Cart = memo(({ items }: Props) => {\n  go(); // here\n});", "Cart"],
    ["destructured parameters", "export function Cart({\n  items,\n}: Props) {\n  go(); // here\n}", "Cart"],
    ["a callback", "function pay() {\n  items.forEach((item) => {\n    go(); // here\n  });\n}", null],
    ["a callback with the function keyword", "function pay() {\n  on('x', function () {\n    go(); // here\n  });\n}", null],
    ["code after a callback", "function pay() {\n  items.forEach((item) => {\n    x();\n  });\n  go(); // here\n}", "pay"],
    ["blocks inside a function", "function pay() {\n  if (a) {\n    for (const b of c) {\n      go(); // here\n    }\n  } else if (d) {\n  }\n}", "pay"],
    ["a call with an object", "function pay() {\n  send({\n    a: go(), // here\n  });\n}", "pay"],
    ["a value in brackets", "function Cart() {\n  const list = (\n    <ul>{go()}</ul> // here\n  );\n}", "Cart"],
    ["the brace on its own line", "function pay()\n{\n  go(); // here\n}", "pay"],
    ["tabs and Windows line ends", "function pay() {\r\n\tgo(); // here\r\n}\r\n", "pay"],
    ["code outside of functions", "function pay() {\n  x();\n}\ngo(); // here", undefined],
    ["a class body", "class Cart {\n  items = go(); // here\n}", undefined],
  ])("knows %s", (_name, code, expected) => {
    expect(here(code)).toBe(expected);
  });

  it("stays quick with hostile code", () => {
    const start = performance.now();
    for (const line of [`function ${" ".repeat(250)}(`, `a(${") : a".repeat(45)}`, `a:${"(".repeat(250)}`, `a<${"<".repeat(250)}`]) {
      findFunctions(`${line}\n`.repeat(4_000));
    }
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});
