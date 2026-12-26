import { randomInt } from "node:crypto";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const randomAddress = () => `198.18.${randomInt(256)}.${randomInt(1, 255)}`;

/** Sends a login with this header to a server behind `hops` proxies, and tells which of the addresses were counted. */
async function countedAddresses(hops: string, addresses: string[]) {
  vi.stubEnv("TRUST_PROXY_HOPS", hops);
  const [{ createApp }, { redis }, { prisma }] = await Promise.all([
    import("../src/app.js"),
    import("../src/lib/redis.js"),
    import("../src/lib/prisma.js"),
  ]);
  try {
    await request(createApp({ healthChecks: {} }))
      .post("/api/auth/login")
      .set("X-Forwarded-For", addresses.join(", "))
      .send({ email: "nobody@example.com", password: "wrong" });
    const counts = await Promise.all(addresses.map((address) => redis.del(`rate:auth-ip:${address}`)));
    return addresses.filter((_, index) => counts[index]);
  } finally {
    redis.disconnect();
    await prisma.$disconnect();
  }
}

it("ignores X-Forwarded-For without a proxy", async () => {
  expect(await countedAddresses("0", [randomAddress()])).toEqual([]);
});

it("believes only the address that the proxy added, not the ones that the client sent", async () => {
  const [forged, real] = [randomAddress(), randomAddress()];
  expect(await countedAddresses("1", [forged, real])).toEqual([real]);
});
