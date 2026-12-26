import { createHmac } from "node:crypto";
import dns, { type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { env } from "../../config/env.js";
import { isPublicAddress } from "./public-address.js";

/** Covers everything from the name lookup to the answer. Shorter than the time a stopping worker gets. */
const TIMEOUT_MS = 5_000;

export interface Webhook {
  url: string;
  secret: string;
  deliveryId: string;
  body: string;
}

export interface WebhookFailure {
  /** Short, and safe to show to the user. */
  message: string;
  /** Set when the receiver asked to slow down. */
  retryAfterMs?: number;
}

const DEFAULT_WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;

class PrivateAddress extends Error {}

const isAllowed = (address: string) => env.ALERTS_ALLOW_PRIVATE_ADDRESSES || isPublicAddress(address);

/**
 * `dns.lookup` occupies one of Node's 4 threads until it ends, which checking passwords needs as well. Slow name servers
 * of a stranger could stop all logins that way. Names inside the own network can depend on it, such as those in the
 * hosts file, so it is used where such addresses are allowed.
 */
async function findAddresses(hostname: string): Promise<LookupAddress[]> {
  if (env.ALERTS_ALLOW_PRIVATE_ADDRESSES) return dns.promises.lookup(hostname, { all: true });
  const resolver = new dns.promises.Resolver({ timeout: 2_000, tries: 2 });
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
  const addresses = [
    ...(v4.status === "fulfilled" ? v4.value.map((address) => ({ address, family: 4 })) : []),
    ...(v6.status === "fulfilled" ? v6.value.map((address) => ({ address, family: 6 })) : []),
  ];
  if (addresses.length === 0 && v4.status === "rejected") throw v4.reason;
  return addresses;
}

/** The connection uses the addresses checked here, so a name cannot point somewhere else after the check. */
const checkedLookup: LookupFunction = (hostname, options, callback) => {
  findAddresses(hostname).then(
    (addresses) => {
      if (!addresses.every(({ address }) => isAllowed(address))) return callback(new PrivateAddress(), "");
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    },
    (err: NodeJS.ErrnoException) => callback(err, ""),
  );
};

/** Receivers calculate the same value from the timestamp header and the raw body. */
export const sign = (secret: string, timestamp: string, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

/** Returns null when the receiver accepted the request. */
export async function sendWebhook(webhook: Webhook, timeoutMs = TIMEOUT_MS): Promise<WebhookFailure | null> {
  try {
    const { status, retryAfter } = await post(webhook, timeoutMs);
    if (status >= 200 && status < 300) return null;
    if (status === 429) return { message: "The server asked to slow down", retryAfterMs: waitTime(retryAfter) };
    return { message: `The server answered with status ${status}` };
  } catch (err) {
    return { message: describe(err) };
  }
}

/** The header holds seconds or a date. */
function waitTime(header: string | undefined): number {
  const seconds = Number(header);
  const ms = Number.isNaN(seconds) ? Date.parse(header ?? "") - Date.now() : seconds * 1_000;
  return Math.ceil(Math.min(Math.max(Number.isNaN(ms) ? DEFAULT_WAIT_MS : ms, 1_000), MAX_WAIT_MS));
}

interface Answer {
  status: number;
  retryAfter: string | undefined;
}

async function post({ url, secret, deliveryId, body }: Webhook, timeoutMs: number): Promise<Answer> {
  const target = new URL(url);
  // Node does not look up addresses that are already numbers.
  const host = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isAllowed(host)) throw new PrivateAddress();

  const timestamp = String(Math.floor(Date.now() / 1_000));
  return new Promise((resolve, reject) => {
    const req = (target.protocol === "https:" ? https : http).request(target, {
      method: "POST",
      // A connection of its own, so that every request goes through the check above.
      agent: false,
      lookup: checkedLookup,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        "user-agent": "DevPulse",
        "x-devpulse-delivery": deliveryId,
        "x-devpulse-timestamp": timestamp,
        "x-devpulse-signature": sign(secret, timestamp, body),
      },
    });
    req.on("response", (res) => {
      resolve({ status: res.statusCode ?? 0, retryAfter: res.headers["retry-after"] });
      // The headers are enough. Redirects are not followed, and the body is never read.
      res.on("error", () => {});
      res.destroy();
    });
    req.on("error", reject);
    // Without this, an answer that is not HTTP as expected, such as an upgrade, would leave the promise open.
    req.on("close", () => reject(new Error("Closed without an answer")));
    req.end(body);
  });
}

function describe(err: unknown): string {
  if (err instanceof PrivateAddress) return "The address is not on the public internet";
  const { name, code } = err as NodeJS.ErrnoException;
  if (name === "AbortError" || name === "TimeoutError") return "The server did not answer in time";
  if (code === "ENOTFOUND" || code === "ENODATA") return "The server name was not found";
  return code ? `The connection failed (${code})` : "The connection failed";
}
