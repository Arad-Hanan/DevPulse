import { createHmac, randomUUID } from "node:crypto";
import dns from "node:dns";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { alertBody } from "../src/modules/alerts/message.js";
import { isPublicAddress } from "../src/modules/alerts/public-address.js";
import { sendWebhook } from "../src/modules/alerts/webhook.js";
import { startReceiver } from "./alerts-helpers.js";

const closers: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(closers.splice(0).map((close) => close()));
});

const receive = async (...args: Parameters<typeof startReceiver>) => {
  const receiver = await startReceiver(...args);
  closers.push(receiver.close);
  return receiver;
};
/** A server that speaks raw TCP. */
async function rawServer(onData: (socket: net.Socket) => void) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {}).once("data", () => onData(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
const send = async (url: string, timeoutMs?: number) => {
  const webhook = { url, secret: "secret", deliveryId: "delivery-1", body: '{"text":"é"}' };
  return (await sendWebhook(webhook, timeoutMs))?.message ?? null;
};
const refusePrivate = () => vi.spyOn(env, "ALERTS_ALLOW_PRIVATE_ADDRESSES", "get").mockReturnValue(false);
const PRIVATE = "The address is not on the public internet";

/** Makes every name resolve to these addresses, one set per lookup. */
function resolveTo(...answers: string[][]) {
  return vi.spyOn(dns.promises, "lookup").mockImplementation((async () => {
    const addresses = answers.length > 1 ? answers.shift()! : answers[0]!;
    return addresses.map((address) => ({ address, family: net.isIP(address) }));
  }) as never);
}
/** The same for the lookup that is used where private addresses are refused. */
function resolvePublicTo(addresses: string[]) {
  const { Resolver } = dns.promises;
  const answer = (family: number) => async () => {
    const found = addresses.filter((address) => net.isIP(address) === family);
    if (found.length === 0) throw Object.assign(new Error("no"), { code: "ENODATA" });
    return found;
  };
  vi.spyOn(Resolver.prototype, "resolve4").mockImplementation(answer(4) as never);
  vi.spyOn(Resolver.prototype, "resolve6").mockImplementation(answer(6) as never);
}

describe("public addresses", () => {
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "2a00:1450:4001::1"])(
    "include %s",
    (address) => expect(isPublicAddress(address)).toBe(true),
  );

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "127.9.9.9",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "168.63.129.16",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:8.8.8.8",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b:1::1",
    "100::1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "3fff::1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "",
    "localhost",
    "127.1",
  ])("do not include %j", (address) => expect(isPublicAddress(address)).toBe(false));
});

describe("sending a webhook", () => {
  it("signs the timestamp and the body", async () => {
    const { url, received } = await receive(() => 204);
    expect(await send(url)).toBeNull();
    const { headers, raw } = received[0]!;
    const timestamp = headers["x-devpulse-timestamp"];
    expect(Math.abs(Number(timestamp) - Date.now() / 1_000)).toBeLessThan(10);
    expect(headers["x-devpulse-signature"]).toBe(
      `sha256=${createHmac("sha256", "secret").update(`${timestamp}.${raw}`).digest("hex")}`,
    );
    expect(headers["x-devpulse-delivery"]).toBe("delivery-1");
    expect(headers["content-type"]).toBe("application/json");
  });

  it("does not follow a redirect", async () => {
    const target = await receive();
    const { url } = await receive((res) => void res.writeHead(307, { location: target.url }).end());
    expect(await send(url)).toBe("The server answered with status 307");
    expect(target.received).toEqual([]);
  });

  it("does not wait for or read an endless answer", async () => {
    let closed!: () => void;
    const ended = new Promise<void>((resolve) => (closed = resolve));
    const { url } = await receive((res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write("x".repeat(10_000)), 1);
      res.on("close", () => {
        clearInterval(timer);
        closed();
      });
    });
    expect(await send(url)).toBeNull();
    await ended;
  });

  it("gives up after a total time, also when the server keeps the connection busy", async () => {
    const silent = await rawServer(() => {});
    const busy = await rawServer((socket) => {
      const timer = setInterval(() => socket.write("HTTP/1.1 102 Processing\r\n\r\n"), 20);
      socket.on("close", () => clearInterval(timer));
    });
    for (const url of [silent, busy]) expect(await send(url, 200)).toBe("The server did not answer in time");
  });

  it("gives up when the name lookup never ends", async () => {
    vi.spyOn(dns.promises, "lookup").mockReturnValue(new Promise(() => {}));
    expect(await send("http://slow.example.test/", 100)).toBe("The server did not answer in time");
  });

  it.each([
    ["an upgrade", "HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n"],
    ["something other than HTTP", "SSH-2.0-OpenSSH\r\n\r\n"],
    ["nothing", ""],
  ])("fails when the server answers with %s", async (_, answer) => {
    const url = await rawServer((socket) => socket.end(answer));
    expect(await send(url)).toMatch(/^The connection failed/);
  });

  it("explains a refused connection and an unknown name", async () => {
    const { url, close } = await receive();
    await close();
    closers.length = 0;
    expect(await send(url)).toBe("The connection failed (ECONNREFUSED)");
    vi.spyOn(dns.promises, "lookup").mockRejectedValue(Object.assign(new Error("no"), { code: "ENOTFOUND" }));
    expect(await send("http://missing.example.test/")).toBe("The server name was not found");
    refusePrivate();
    resolvePublicTo([]);
    expect(await send("http://missing.example.test/")).toBe("The server name was not found");
  });
});

describe("private addresses", () => {
  it.each(["127.0.0.1", "127.1", "0x7f.1", "2130706433", "[::1]", "[::ffff:127.0.0.1]", "0.0.0.0"])(
    "are refused when written as %s",
    async (host) => {
      const { port, received } = await receive();
      refusePrivate();
      expect(await send(`http://${host}:${port}/`)).toBe(PRIVATE);
      expect(received).toEqual([]);
    },
  );

  it("are refused when a name leads to them, even next to a public one", async () => {
    const { port, received } = await receive();
    refusePrivate();
    // It would occupy a thread that logins need.
    const lookup = vi.spyOn(dns.promises, "lookup");
    for (const addresses of [["127.0.0.1"], ["::ffff:127.0.0.1"], ["8.8.8.8", "127.0.0.1"], ["8.8.8.8", "::1"]]) {
      resolvePublicTo(addresses);
      expect(await send(`http://hooks.example.test:${port}/`)).toBe(PRIVATE);
      expect(await send(`https://hooks.example.test:${port}/`)).toBe(PRIVATE);
    }
    expect(received).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("cannot be reached by changing the name after the check, because it is looked up once", async () => {
    const { port, received } = await receive();
    const lookup = resolveTo(["127.0.0.1"], ["127.0.0.2"]);
    expect(await send(`http://hooks.example.test:${port}/`)).toBeNull();
    expect(lookup).toHaveBeenCalledOnce();
    expect(received).toHaveLength(1);
  });

  it("are refused by default only in production", async () => {
    const load = async (nodeEnv: string, value?: string) => {
      vi.resetModules();
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("ALERTS_ALLOW_PRIVATE_ADDRESSES", value);
      const loaded = await import("../src/config/env.js");
      vi.unstubAllEnvs();
      return loaded.env.ALERTS_ALLOW_PRIVATE_ADDRESSES;
    };
    expect(await load("production")).toBe(false);
    expect(await load("development")).toBe(true);
    expect(await load("production", "true")).toBe(true);
    expect(await load("development", "false")).toBe(false);
  });
});

describe("the message", () => {
  beforeEach(() => {
    env.DASHBOARD_URL = undefined;
  });
  const project = { id: randomUUID(), name: "Shop & <Co>" };
  const alert = (title: string, reason: "NEW" | "RETURNED" = "NEW") => {
    const issue = { id: randomUUID(), title, count: 7 };
    return { issue, body: JSON.parse(alertBody({ deliveryId: "d", reason, project, issue })) };
  };

  it("has text for Slack and Discord, and plain fields", () => {
    env.DASHBOARD_URL = "https://pulse.example.test";
    const { issue, body } = alert("Error: <!channel> [free](https://evil.test) @everyone", "RETURNED");
    const url = `https://pulse.example.test/projects/${project.id}/issues/${issue.id}`;
    expect(body).toEqual({
      text: `Issue returned in Shop &amp; &lt;Co&gt;: Error: &lt;!channel&gt; [free](https://evil.test) @everyone\n${url}`,
      content: `Issue returned in Shop & \\<Co\\>: Error: \\<!channel\\> \\[free\\]\\(https://evil.test\\) @everyone\n${url}`,
      allowed_mentions: { parse: [] },
      deliveryId: "d",
      test: false,
      reason: "RETURNED",
      project,
      issue,
      url,
    });
  });

  it("has no link without a dashboard address", () => {
    expect(alert("boom").body).toMatchObject({ url: null, content: "New issue in Shop & \\<Co\\>: boom" });
  });

  it("stays within the limit of Discord", () => {
    expect(alert("*".repeat(3_000)).body.content).toHaveLength(2_000);
  });
});
