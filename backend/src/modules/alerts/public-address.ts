import { BlockList, isIP } from "node:net";

/** Special-purpose ranges from the IANA registries. */
const notPublic = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  // Looks public, but Azure serves machine settings from it.
  "168.63.129.16/32",
  // Teredo and other special uses, documentation, and 6to4, which contains an IPv4 address.
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [address, prefix] = range.split("/");
  notPublic.addSubnet(address!, Number(prefix), address!.includes(":") ? "ipv6" : "ipv4");
}

/** All public IPv6 addresses are in this range. IPv4-mapped, local and translated ones are outside it. */
const publicIPv6 = new BlockList();
publicIPv6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !notPublic.check(address, "ipv4");
  return version === 6 && publicIPv6.check(address, "ipv6") && !notPublic.check(address, "ipv6");
}
