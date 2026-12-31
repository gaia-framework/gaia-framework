import { expect } from 'chai';
import { ZodError } from 'zod';
import { BackendConfigSchema } from '../../../../../../config/schema.js';
import { createBrowserAddressGuard } from './BrowserAddressGuard.js';

describe('Puppeteer network restrictions', () => {
  it('accepts network prefixes and rejects invalid settings when reading backend configuration', () => {
    const parse = (blockedCidrs: string[]) => BackendConfigSchema.parse({
      database: { type: 'sqlite', sqlite: { filename: ':memory:' } },
      cache: { redis: { enabled: false } },
      runtime: { deploymentMode: 'standalone', processRole: 'combined' },
      tools: { puppeteer: { blockedCidrs, requireSandbox: true } },
    });
    const ranges = ['192.0.2.0/24', '2001:db8:1234::/48'];
    expect(parse(ranges).tools?.puppeteer).to.deep.equal({ blockedCidrs: ranges, requireSandbox: true });
    for (const invalid of ['example.org', '192.0.2.0/33', '2001:db8::/129']) {
      expect(() => parse([invalid])).to.throw(ZodError);
    }
  });

  it('denies platform and special addresses even without operator-configured ranges', () => {
    const guard = createBrowserAddressGuard({ getOptionalStringArray: () => undefined });
    for (const address of ['168.63.129.16', '::ffff:168.63.129.16', '2001:1::1', '3fff::1', '4000::1']) {
      expect(() => guard(address)).to.throw('restricted');
    }
    expect(() => guard('2606:4700:4700::1111')).not.to.throw();
  });

  it('adds operator exclusions for both families and mapped IPv4 addresses', () => {
    const guard = createBrowserAddressGuard({
      getOptionalStringArray: key => {
        expect(key).to.equal('tools.puppeteer.blockedCidrs');
        return ['192.0.2.0/24', '2001:db8:1234::/48'];
      },
    });
    for (const address of ['192.0.2.127', '::ffff:192.0.2.1', '2001:db8:1234::1']) {
      expect(() => guard(address)).to.throw('restricted');
    }
    expect(() => guard('192.0.3.1')).not.to.throw();
    expect(() => guard('2001:db8:1235::1')).not.to.throw();
  });
});
