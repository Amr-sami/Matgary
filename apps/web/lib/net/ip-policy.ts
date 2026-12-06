// Outbound-address policy for server-side requests to third-party hosts
// (SEC-03). A destination is allowed only when EVERY address it resolves to
// is a public unicast address. Loopback, private (RFC 1918), CGNAT, link-local
// (incl. the 169.254.169.254 cloud metadata endpoint), multicast, reserved,
// documentation/benchmark ranges and their IPv6 equivalents (ULA, link-local,
// site-local, v4-mapped/translated, 6to4, Teredo, NAT64) are refused.
//
// The input is an address string as returned by dns.lookup — not a hostname.
// Hostnames that look like alternate IP encodings ("0x7f.1", "2130706433")
// never reach this point: callers allow-list hostnames first, and the WHATWG
// URL parser canonicalises those encodings to dotted quads anyway.

import { BlockList, isIP } from "node:net";

// Separate lists: Node's BlockList matches IPv4 addresses against
// IPv4-mapped IPv6 rules, so mixing the families would block every v4.
const blocked = new BlockList();
const blocked6 = new BlockList();

// IPv4 special-purpose registry (RFC 6890 and successors).
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + limited broadcast
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}

// IPv6: anything outside 2000::/3 (global unicast) is refused outright below;
// these are the special ranges carved out of 2000::/3 plus a few explicit
// entries kept for clarity.
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::ffff:0:0", 96], // IPv4-mapped
  ["64:ff9b::", 96], // NAT64 well-known
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard-only
  ["2001::", 23], // IETF protocol assignments (incl. Teredo 2001::/32)
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4 (embeds an arbitrary IPv4)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blocked6.addSubnet(net, prefix, "ipv6");
}

/** True only for a syntactically valid, publicly routable unicast address. */
export function isPublicAddress(address: string): boolean {
  if (typeof address !== "string") return false;
  // Zone ids ("fe80::1%eth0") are link-scoped by definition.
  if (address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) {
    const lower = address.toLowerCase();
    // Dotted-quad tail ("::ffff:127.0.0.1", "::127.0.0.1") — v4-embedded
    // forms are never a legitimate public destination for our providers.
    if (lower.includes(".")) return false;
    if (blocked6.check(lower, "ipv6")) return false;
    // Only global unicast 2000::/3 remains acceptable.
    const first = parseInt(lower.split(":")[0] || "0", 16);
    return first >= 0x2000 && first <= 0x3fff;
  }
  return false;
}
