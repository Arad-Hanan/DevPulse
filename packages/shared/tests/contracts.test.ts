import { describe, expect, it } from "vitest";
import {
  createAlertRuleSchema,
  ingestEventSchema,
  issueListQuerySchema,
  registerSchema,
  sourceMapUploadSchema,
  updateAlertRuleSchema,
  updateProjectSchema,
} from "../src/index.js";

describe("ingestEventSchema", () => {
  it("accepts a message alone", () => {
    expect(ingestEventSchema.parse({ message: "Boom" })).toEqual({ type: "Error", message: "Boom" });
  });

  it("rejects a missing message and an invalid timestamp", () => {
    expect(ingestEventSchema.safeParse({}).success).toBe(false);
    expect(ingestEventSchema.safeParse({ message: "x", timestamp: "yesterday" }).success).toBe(false);
  });

  it("removes characters PostgreSQL cannot store, including inside the payload", () => {
    const event = ingestEventSchema.parse({
      message: "a\0b\ud800",
      payload: { "k\0": ["v\0", { deep: "\udc00" }], n: 1, nothing: null },
    });
    expect(event.message).toBe("ab\ufffd");
    expect(event.payload).toEqual({ k: ["v", { deep: "\ufffd" }], n: 1, nothing: null });
  });

  it("cuts deep nesting in the payload", () => {
    let deep: unknown = "bottom";
    for (let i = 0; i < 500; i++) deep = [deep];
    const { payload } = ingestEventSchema.parse({ message: "x", payload: { deep, ok: { a: [1] } } });
    expect(JSON.stringify(payload)).toBe(JSON.stringify({ deep: JSON.parse("[".repeat(19) + '"[Truncated]"' + "]".repeat(19)), ok: { a: [1] } }));
  });

  it("cuts long text, and never leaves half an emoji at the cut", () => {
    const { message } = ingestEventSchema.parse({ message: "a".repeat(1_999) + "😀" });
    expect(message).toHaveLength(2_000);
    expect(message.isWellFormed()).toBe(true);
  });
});

describe("API schemas", () => {
  it("normalises the email", () => {
    expect(registerSchema.parse({ email: " A@Example.COM ", password: "long-enough" }).email).toBe("a@example.com");
  });

  it("applies page defaults and limits", () => {
    expect(issueListQuerySchema.parse({ limit: "20", status: "RESOLVED" })).toEqual({ limit: 20, status: "RESOLVED" });
    expect(issueListQuerySchema.parse({}).limit).toBe(50);
    expect(issueListQuerySchema.safeParse({ limit: "1000" }).success).toBe(false);
  });
});

describe("project and alert settings", () => {
  it("writes website addresses the way browsers send them", () => {
    const parse = (origin: string) => updateProjectSchema.safeParse({ allowedOrigins: [origin] }).data?.allowedOrigins?.[0];
    expect(parse(" https://Shop.example.com/ ")).toBe("https://shop.example.com");
    expect(parse("https://shop.example.com:443")).toBe("https://shop.example.com");
    expect(parse("http://localhost:80")).toBe("http://localhost");
    expect(parse("http://localhost:5174")).toBe("http://localhost:5174");
    expect(parse("https://my_shop.example.com")).toBe("https://my_shop.example.com");
    expect(parse("https://münchen.de")).toBe("https://xn--mnchen-3ya.de");
    expect(parse("http://127.1")).toBe("http://127.0.0.1");
    expect(parse("http://[::1]:5174")).toBe("http://[::1]:5174");
    for (const bad of ["shop.example.com", "https://shop.example.com/cart", "https://*.example.com", "ftp://a.com", "https://a@b.com", "null", "http://:80"]) {
      expect({ bad, parsed: parse(bad) }).toEqual({ bad, parsed: undefined });
    }
  });

  it("accepts only web addresses for alerts, and does not reset missing fields in an update", () => {
    expect(createAlertRuleSchema.parse({ url: "https://example.com/hook" })).toMatchObject({ onNew: true, onReturned: true, enabled: true });
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "example.com"]) {
      expect(createAlertRuleSchema.safeParse({ url }).success).toBe(false);
    }
    expect(updateAlertRuleSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });

  it("treats an empty environment or release as missing", () => {
    const event = ingestEventSchema.parse({ message: "x", environment: " ", release: " 1.0 " });
    expect(event.environment).toBeUndefined();
    expect(event.release).toBe("1.0");
  });
});

describe("sourceMapUploadSchema", () => {
  const file = (value: string) => sourceMapUploadSchema.safeParse({ release: "1", file: value }).data?.file;

  it("writes paths in one way and refuses those that lead elsewhere", () => {
    expect(file("assets\\index.js")).toBe("assets/index.js");
    expect(file("./assets/index.js")).toBe("assets/index.js");
    expect(file("/index.js")).toBe("index.js");
    for (const bad of ["", "/", "a//b.js", "../a.js", "a/../b.js", "a\0.js", "\ud800.js", "a".repeat(501)]) {
      expect({ bad, parsed: file(bad) }).toEqual({ bad, parsed: undefined });
    }
  });

  it("reads the release like that of an event", () => {
    const release = ` ${"r".repeat(300)}`;
    expect(sourceMapUploadSchema.parse({ release, file: "a.js" }).release).toBe(
      ingestEventSchema.parse({ message: "x", release }).release,
    );
  });
});
