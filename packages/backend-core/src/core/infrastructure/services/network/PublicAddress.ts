import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type AddressResolver = (
  hostname: string,
) => Promise<ResolvedAddress[]>;

export const resolveHostAddresses: AddressResolver = async host =>
  await lookup(host, { all: true, verbatim: true }) as ResolvedAddress[];

const DISALLOWED_IPV6_TRANSITION_RANGES = [
  ipaddr.parseCIDR("::/96"),
  ipaddr.parseCIDR("64:ff9b::/96"),
  ipaddr.parseCIDR("64:ff9b:1::/48"),
  ipaddr.parseCIDR("2001::/32"),
  ipaddr.parseCIDR("2002::/16"),
] as const;

export function assertPublicAddress(address: string, family: number): void {
  if ((family !== 4 && family !== 6) || isIP(address) !== family) throw new Error("Destination address is not public");
  const parsed = ipaddr.parse(address);
  const normalized = parsed instanceof ipaddr.IPv6
    ? normalizeIpv6Address(parsed)
    : parsed;
  if (normalized.range() !== "unicast") {
    throw new Error("Destination address is not public");
  }
}

function normalizeIpv6Address(address: ipaddr.IPv6): ipaddr.IPv4 | ipaddr.IPv6 {
  if (address.isIPv4MappedAddress()) return address.toIPv4Address();
  if (DISALLOWED_IPV6_TRANSITION_RANGES.some(range => address.match(range))) {
    throw new Error("Destination address is not public");
  }
  return address;
}

export async function resolvePublicAddress(
  hostname: string,
  resolver?: AddressResolver,
  guard?: (address: string) => void,
): Promise<ResolvedAddress> {
  const addresses = await resolvePublicAddresses(hostname, resolver, guard);
  return addresses[0]!;
}

export async function resolvePublicAddresses(
  hostname: string,
  resolver: AddressResolver = resolveHostAddresses,
  guard?: (address: string) => void,
): Promise<ResolvedAddress[]> {
  const normalizedHostname = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const literalFamily = isIP(normalizedHostname);
  if (literalFamily) {
    const address = { address: normalizedHostname, family: literalFamily as 4 | 6 };
    assertPublicAddress(address.address, address.family);
    guard?.(address.address);
    return [address];
  }

  const addresses = await resolver(normalizedHostname);
  if (addresses.length === 0) throw new Error("Destination host did not resolve");
  for (const address of addresses) {
    assertPublicAddress(address.address, address.family);
    guard?.(address.address);
  }
  return addresses;
}
