import { describe, expect, it } from "vitest";
import { ingestEventSchema, issueListQuerySchema, registerSchema } from "../src/index.js";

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
