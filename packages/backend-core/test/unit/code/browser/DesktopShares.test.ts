import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopShares } from '../../../../src/infrastructure/code/browser/desktop/DesktopShares.js';
import type { Access } from '../../../../src/infrastructure/code/browser/targets/Targets.js';

describe('Explicit Chrome tab share', () => {
  it('binds an approved tab to one task, delivers input once and revokes both sides on stop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gaia-tab-'));
    const lifetime = new AbortController();
    try {
      const keyFile = join(dir, 'key');
      const key = randomBytes(32);
      await writeFile(keyFile, key, { mode: 0o600 });
      const origin = 'https://example.com';
      const host = 'work';
      const id = randomUUID();
      const tab = { owner: 'a', id: host, label: 'My Chrome', origins: [origin], keyFile };
      const grant = {
        users: ['a'],
        interactive: true,
        agentDebug: true,
        browser: { chrome: [tab] },
      } as Access['grant'];
      const shares = new DesktopShares(() => [grant], lifetime.signal);
      const options = (owner = 'a', task = 'first') =>
        shares.targets({ grant, task: { owner, id: task } } as Access);
      const sign = (direction: string, body: string) =>
        createHmac('sha256', key)
          .update(direction + '/' + host + '/' + body)
          .digest('hex');
      const poll = async (sequence: number, fields: object = {}) => {
        const body = JSON.stringify({ id, sequence, at: Date.now(), origin, ...fields });
        const response = await shares.poll({ host, body, signature: sign('request', body) });
        assert.equal(response.signature, sign('response', response.body));
        return JSON.parse(response.body);
      };

      assert.equal(options().length, 0);
      await assert.rejects(shares.poll({ host, body: '{}', signature: '0'.repeat(64) }), { status: 403 });
      await assert.rejects(poll(1, { origin: 'https://elsewhere.test' }), { status: 403 });
      await poll(1);
      await assert.rejects(poll(1), { status: 409 });
      assert.equal(options('b').length, 0);
      const destination = options()[0];
      const driver = await destination.open({ op: 'open' });
      assert.equal(options('a', 'another').length, 0);
      await assert.rejects(destination.open({ op: 'open' }), { status: 409 });

      const pending = driver.perform({ op: 'click', x: 1, y: 2 });
      const { command } = await poll(2);
      assert.deepEqual(command.input, { op: 'click', x: 1, y: 2 });
      const none = await poll(3);
      assert.equal(none.command, undefined);
      const image = {
        jpeg: '/9j/AA==',
        width: 160,
        height: 160,
        page: 'Done',
        address: 'private',
        untrusted: 'discard',
      };
      await poll(4, { reply: { id: command.id, frame: image } });
      const frame = await pending;
      assert.equal(frame.page, 'Done');
      assert.equal(frame.address, origin);
      assert.ok(!('untrusted' in frame));

      const rejected = assert.rejects(driver.perform({ op: 'key', key: 'Enter' }), { status: 422 });
      const next = await poll(5);
      await poll(6, { reply: { id: next.command.id, rejected: true } });
      await rejected;

      const edge = assert.rejects(driver.perform({ op: 'scroll', x: 1, y: 2, deltaY: 50 }), {
        status: 422,
        message: /did not scroll/,
      });
      const scrolled = await poll(7);
      await poll(8, { reply: { id: scrolled.command.id, rejected: true } });
      await edge;

      driver.control?.('agent');
      const first = randomUUID();
      const second = randomUUID();
      const tabs = [
        { id: first, active: true, title: 'First' },
        { id: second, active: false, title: 'Second' },
      ];
      const multi = driver.perform({ op: 'read' });
      const grouped = await poll(9);
      assert.equal(grouped.controller, 'agent');
      await poll(10, { reply: { id: grouped.command.id, frame: { ...image, tabs } } });
      await assert.rejects(multi, { status: 410 });
      await driver.close();
      assert.equal(options().length, 0);
      assert.equal((await poll(11)).stop, true);
      await assert.rejects(poll(1), { status: 409 });
      await assert.rejects(driver.perform({ op: 'read' }), { status: 410 });
    } finally {
      lifetime.abort();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
