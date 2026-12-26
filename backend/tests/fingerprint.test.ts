import { describe, expect, it } from "vitest";
import { fingerprint, normaliseMessage, parseFrames } from "../src/workers/fingerprint.js";

const chrome = (host: string, file: string, line: number) => `TypeError: Cannot read properties of undefined
    at renderCart (https://${host}/assets/${file}?v=${line}:${line}:15)
    at async Object.load [as run] (https://${host}/assets/${file}:${line + 7}:3)
    at Array.map (<anonymous>)
    at https://${host}/assets/${file}:${line + 9}:1`;

const firefox = (host: string, file: string, line: number) =>
  `renderCart@https://${host}/assets/${file}?v=${line}:${line}:15\nload/<@https://${host}/assets/${file}:${line + 7}:3\n`;

const print = (stackTrace?: string, message = "boom", type = "TypeError") => fingerprint({ type, message, stackTrace });

describe("fingerprint", () => {
  it.each([
    ["Chrome", chrome],
    ["Firefox", firefox],
  ])("groups %s stacks across positions, hosts, query strings and build hashes", (_name, stack) => {
    const original = print(stack("shop.example.com", "index-DkX9_a2b.js", 10));
    expect(print(stack("localhost:5173", "index-B-x9aZ2q.js", 98))).toBe(original);
    expect(print(stack("shop.example.com", "checkout-DkX9_a2b.js", 10))).not.toBe(original);
    expect(print(stack("shop.example.com", "index-DkX9_a2b.js", 10), "boom", "RangeError")).not.toBe(original);
  });

  it("reads the frame formats of every browser", () => {
    expect(parseFrames(chrome("a.com", "main.3f2a1b9c.js", 1))).toEqual([
      { name: "renderCart", file: "/assets/main.*.js" },
      { name: "Object.load [as run]", file: "/assets/main.*.js" },
      { name: "", file: "/assets/main.*.js" },
    ]);
    expect(parseFrames("global code@https://a.com/x.js:1:2\nmap@[native code]\nhttps://a.com/@scope/y.js:3:4")).toEqual([
      { name: "global code", file: "/x.js" },
      { name: "", file: "/@scope/y.js" },
    ]);
    expect(parseFrames("run@https://a.com/x.js line 3 > eval:1:1")).toEqual([{ name: "run", file: "/x.js" }]);
    expect(parseFrames("Error\n at eval (eval at run (https://a.com/x.js:1:2), <anonymous>:1:1)")).toEqual([
      { name: "eval", file: "/x.js" },
    ]);
  });

  it("reads Node stacks from any system and skips Node's own code", () => {
    const stack = `Error: x
    at node:internal/main:1:1
    at new Cart (C:\\Program Files (x86)\\app\\cart.js:3:9)
    at async file:///app/server.js:10:1
    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)`;
    expect(parseFrames(stack)).toEqual([
      { name: "new Cart", file: "C:/Program Files (x86)/app/cart.js" },
      { name: "", file: "/app/server.js" },
    ]);
  });

  it.each(["user-settings.js", "my-app-main.js", "useFetch.js", "jquery-3.6.0.min.js", "component2.js"])(
    "does not take the file name %s for a build hash",
    (file) => {
      expect(parseFrames(`f@https://a.com/${file}:1:1`)[0]!.file).toBe(`/${file}`);
    },
  );

  it.each(["main.3f2a1b9c.js", "main-3f2a1b9c4d5e6f708192.js", "main.DkX9_a2b.js", "main-ABCDEFGH.js"])(
    "replaces the build hash in %s",
    (file) => {
      expect(parseFrames(`f@https://a.com/${file}:1:1`)[0]!.file).toMatch(/^\/main[.-]\*\.js$/);
    },
  );

  it("uses the message when there is no usable stack", () => {
    expect(print(undefined, "User 123 not found")).toBe(print("", "User 456 not found"));
    expect(print(undefined, "User 123 not found")).toBe(print("no frames here", "User 456 not found"));
    expect(print(undefined, "User 123 not found")).not.toBe(print(undefined, "Order 123 not found"));
    expect(print(undefined, "boom", "A")).not.toBe(print(undefined, "boom", "B"));
  });

  it.each(["https://a.com/app.js", "onClick (https://a.com/assets/index-DkX9_a2b.js", "HTMLButtonElement.<anonymous> (https://a.com/main.js"])(
    "keeps different bugs apart when they share the frame %s",
    (frame) => {
      const stack = (line: number) => `TypeError\n    at ${frame}:${line}:1${frame.includes("(") ? ")" : ""}`;
      expect(print(stack(10), "reading 'total'")).not.toBe(print(stack(900), "cart.checkout is not a function"));
      expect(print(stack(10), "id 1")).toBe(print(stack(11), "id 2"));
    },
  );

  it("normalises numbers, UUIDs and long hex in messages", () => {
    expect(normaliseMessage("0190a5f2-7c1b-7def-8a3b-1c2d3e4f5a6b took 1.5s at 0xdeadbeef, commit 3f2a1b9c4d")).toBe(
      "* took *s at *, commit *",
    );
  });

  it.each([
    "at " + "(".repeat(49_000),
    "at " + ":1".repeat(24_000),
    "a@" + "1-".repeat(24_000),
    "a.".repeat(25_000),
    "\n".repeat(50_000),
    " ".repeat(50_000),
    ("at eval (eval at " + "(".repeat(900) + ":1:1)\n").repeat(50),
    ("f@" + "a-".repeat(490) + ":1:1\n").repeat(50),
    ("f@" + "1".repeat(990) + ":1\n").repeat(50),
    ("f@" + " line 1".repeat(130) + ":1:1\n").repeat(50),
    ("f@x" + "?".repeat(900) + ":1:1\n").repeat(50),
  ])("stays fast on hostile input %#", (hostile) => {
    const started = performance.now();
    fingerprint({ type: "Error", message: hostile.slice(0, 2_000), stackTrace: hostile });
    expect(performance.now() - started).toBeLessThan(200);
  });
});
