import { createHmac } from "node:crypto";
import dns from "node:dns";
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

class PrivateAddress extends Error {}

const isAllowed = (address: string) => env.ALERTS_ALLOW_PRIVATE_ADDRESSES || isPublicAddress(address);

/** The connection uses the addresses checked here, so a name cannot point somewhere else after the check. */
const checkedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "");
    if (!addresses.every(({ address }) => isAllowed(address))) return callback(new PrivateAddress(), "");
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** Receivers calculate the same value from the timestamp header and the raw body. */
export const sign = (secret: string, timestamp: string, body: string) =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;

/** Returns null when the receiver accepted the request, or else a short reason that is safe to show to the user. */
export async function sendWebhook(webhook: Webhook, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  try {
    const status = await post(webhook, timeoutMs);
    return status >= 200 && status < 300 ? null : `The server answered with status ${status}`;
  } catch (err) {
    return describe(err);
  }
}

async function post({ url, secret, deliveryId, body }: Webhook, timeoutMs: number): Promise<number> {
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
      resolve(res.statusCode ?? 0);
      // The status is enough. Redirects are not followed, and the body is never read.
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
  if (code === "ENOTFOUND") return "The server name was not found";
  return code ? `The connection failed (${code})` : "The connection failed";
}
