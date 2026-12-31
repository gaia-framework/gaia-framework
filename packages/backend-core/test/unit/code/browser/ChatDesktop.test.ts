import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopShares } from '../../../../src/infrastructure/code/browser/desktop/DesktopShares.js';
import type { Access } from '../../../../src/infrastructure/code/browser/targets/Targets.js';

async function withDesktop(check: (context: ReturnType<typeof setup>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-tab-directory-'));
  const lifetime = new AbortController();
  try {
    const keyFile = join(dir, 'key');
    const key = randomBytes(32);
    await writeFile(keyFile, key, { mode: 0o600 });
    await check(setup(key, keyFile, lifetime.signal));
  } finally {
    lifetime.abort();
    await rm(dir, { recursive: true, force: true });
  }
}

function setup(key: Buffer, keyFile: string, signal: AbortSignal) {
  const site = 'https://example.org';
  const config = {
    id: 'desktop',
    owner: 'a',
    label: 'Work Chrome',
    keyFile,
    origins: [site],
    allowTaskRequests: true,
    allowSelectedHttps: true,
  };
  const grant = { users: ['a'], interactive: true, agentDebug: true, browser: { chrome: [config] } };
  const access = { grant, task: { owner: 'a', id: 'work' } } as unknown as Access;
  const shares = new DesktopShares(() => [access.grant], signal);
  const poll = async (payload: object) => {
    const body = JSON.stringify({ id: randomUUID(), sequence: 1, at: Date.now(), ...payload });
    const signature = createHmac('sha256', key)
      .update('request/desktop/' + body)
      .digest('hex');
    const response = await shares.poll({ host: 'desktop', body, signature });
    return JSON.parse(response.body);
  };
  return { config, signal, access, shares, poll, site };
}

describe('Signed Chrome desktop requests', () => {
  it('does not offer a replacement turn to the cancelled approval or expose late directory results', async () => {
    await withDesktop(async ({ access, poll, shares, signal }) => {
      const stop = new AbortController();
      const id = randomUUID();
      const listen = { id, listen: true };
      await poll(listen);
      const first = shares.directory(access, stop.signal);
      const { lookup } = await poll({ ...listen, sequence: 2 });
      const heartbeat = { ...listen, pending: lookup.id };
      assert.equal((await poll({ ...heartbeat, sequence: 3 })).waiting, lookup.id);
      await assert.rejects(poll({ ...heartbeat, sequence: 4, failed: lookup.id }), { status: 403 });
      stop.abort();
      await assert.rejects(first, { status: 410 });
      const second = shares.directory(access, signal);
      const expired = await poll({ ...heartbeat, sequence: 5 });
      assert.equal(expired.waiting, undefined);
      assert.equal(expired.lookup, undefined);
      const replacement = await poll({ ...listen, sequence: 6 });
      assert.notEqual(replacement.lookup.id, lookup.id);
      await poll({ ...listen, sequence: 7, result: { id: lookup.id, items: [] } });
      await poll({ ...listen, sequence: 8, failed: replacement.lookup.id, denied: true });
      await assert.rejects(second, /Chrome access was declined/);
    });
  });

  it('requires both opt-ins for discovery and strips extra fields from the directory', async () => {
    await withDesktop(async ({ config, site, access, poll, shares, signal }) => {
      const listen = { listen: true };
      await assert.rejects(shares.directory(access, signal), { status: 409 });
      config.allowTaskRequests = false;
      await assert.rejects(poll(listen), { status: 403 });
      config.allowTaskRequests = true;
      config.allowSelectedHttps = false;
      await poll(listen);
      await assert.rejects(shares.directory(access, signal), { status: 403 });
      config.allowSelectedHttps = true;
      const pending = shares.directory(access, signal);
      const { lookup } = await poll(listen);
      assert.deepEqual(lookup.origins, [site]);
      assert.equal(lookup.allowSelectedHttps, true);
      const item = { id: randomUUID(), title: 'Test', site };
      const reply = (extra: object) =>
        poll({ ...listen, result: { id: lookup.id, items: [{ ...item, ...extra }] } });
      await assert.rejects(reply({ site: site + '/private' }), { status: 403 });
      await reply({ path: '/private', tabId: 43 });
      assert.deepEqual(await pending, [item]);
    });
  });

  it('never offers a chat share as a toolbar target and excludes other tasks while it is active', async () => {
    await withDesktop(async ({ access, poll, shares, signal, site }) => {
      await poll({ listen: true });
      const pending = shares.fromChat(access, { site: 'example.org' }, signal);
      const { lookup } = await poll({ listen: true });
      assert.equal(lookup.selector.site, 'example.org');
      const id = randomUUID();
      await poll({ origin: site, request: lookup.id, id });
      const driver = await pending;
      assert.deepEqual(shares.targets(access), []);
      await assert.rejects(shares.directory(access, signal), { status: 409 });
      await driver.close();
      assert.equal((await poll({ origin: site, id, sequence: 2 })).stop, true);
      await assert.rejects(poll({ origin: site, request: lookup.id }), { status: 409 });
    });
  });
});
