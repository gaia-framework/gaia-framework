import type { ConfigService } from '@gaia-framework/config';
import ipaddr from 'ipaddr.js';

// Apply the same global IPv6 routing boundary as the MCP runtime. Azure also
// routes a public-looking platform address to the host's virtual infrastructure.
const globalV6 = ipaddr.parseCIDR('2000::/3');
const excludedV6 = ['2001::/23', '2002::/16', '3fff::/20'].map(cidr => ipaddr.parseCIDR(cidr));

/** Additional browser-only restrictions, applied to every validated DNS answer. */
export function createBrowserAddressGuard(config: Pick<ConfigService, 'getOptionalStringArray'>) {
  let networks: ReturnType<typeof ipaddr.parseCIDR>[] | undefined;

  return (address: string): void => {
    networks ??= (config.getOptionalStringArray('tools.puppeteer.blockedCidrs') ?? [])
      .map(cidr => ipaddr.parseCIDR(cidr));
    const raw = ipaddr.parse(address);
    const ip = raw instanceof ipaddr.IPv6 && raw.isIPv4MappedAddress() ? raw.toIPv4Address() : raw;
    const blocked = networks.some(range =>
      (range[0].kind() === ip.kind() && ip.match(range)) ||
      (ip !== raw && range[0].kind() === raw.kind() && raw.match(range)),
    );
    if (blocked || ip.toString() === '168.63.129.16' ||
      (ip.kind() === 'ipv6' && (!ip.match(globalV6) || excludedV6.some(range => ip.match(range))))) {
      throw new Error('Destination is restricted by the browser network policy');
    }
  };
}
