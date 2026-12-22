import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { parseBrowserUrl, BrowserEgress, connectResolved } from './BrowserEgress.js';
import { resolvePublicAddress } from '../../../../services/network/PublicAddress.js';

describe('Puppeteer outbound policy', () => {
  it('accepts public web destinations and rejects non-web, private and credentialed destinations', () => {
    assert.equal(parseBrowserUrl('https://example.com:8443/path#heading').port, '8443');
    assert.equal(parseBrowserUrl('http://example.com/').protocol, 'http:');
    for (const url of [
      'invalid', 'about:blank', 'data:text/plain,fixture', 'file:///fixture.txt',
      'ftp://example.com/', 'https://user@example.com/', 'http://localhost./',
      'http://test.local/', 'http://127.0.0.1/', 'https://[::1]/', 'http://[::ffff:10.1.2.3]/',
    ]) assert.throws(() => parseBrowserUrl(url), url);
  });

  it('applies address restrictions to every DNS answer and direct addresses', async () => {
    const allowed = { address: '8.8.8.8', family: 4 } as const;
    const local = { address: '192.168.0.1', family: 4 } as const;
    await assert.rejects(resolvePublicAddress('mixed.example', async () => [allowed, local]), /not public/);
    await assert.rejects(resolvePublicAddress('empty.example', async () => []), /did not resolve/);
    const deny = () => { throw new Error('Operator policy'); };
    await assert.rejects(resolvePublicAddress('fixture.example', async () => [allowed], deny), /Operator policy/);
    await assert.rejects(resolvePublicAddress(allowed.address, undefined, deny), /Operator policy/);
  });

  it('tries the next approved address when the first route is unavailable', async () => {
    // Exercise the socket transport alone with an IPv4-only fixture.
    const server = createServer(socket => socket.end('connected'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = server.address();
    assert(endpoint && typeof endpoint !== 'string');
    const socket = connectResolved('fixture.invalid', endpoint.port, [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ]);
    try {
      const [data] = await once(socket, 'data');
      assert.equal(data.toString(), 'connected');
    } finally {
      socket.destroy();
      server.close();
    }
  });

  it('pins the validated literal on every connection and closes sockets when the proxy closes', async () => {
    const answers = ['8.8.8.8', '10.0.0.1'];
    const dials: string[] = [];
    const proxy = new BrowserEgress(undefined, async () => [{ address: answers.shift()!, family: 4 }],
      (_host, port, addresses) => {
        dials.push(...addresses.map(({ address }) => `${address}:${port}`));
        throw new Error('No external connections in tests');
      });
    const endpoint = new URL(await proxy.listen());
    try {
      for (let i = 0; i < 2; i++) {
        const socket = createConnection(Number(endpoint.port), endpoint.hostname);
        await once(socket, 'connect');
        const greeting = once(socket, 'data');
        socket.write(Buffer.from([5, 1, 0]));
        assert.deepEqual((await greeting)[0], Buffer.from([5, 0]));
        const closed = once(socket, 'close');
        const host = Buffer.from('fixture.example');
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([1, 187])]));
        await closed;
      }
      assert.deepEqual(dials, ['8.8.8.8:443']);
      assert.deepEqual(answers, []);
    } finally {
      proxy.close();
    }
  });
});
