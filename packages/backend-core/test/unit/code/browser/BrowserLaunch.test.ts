import assert from 'node:assert/strict';
import sinon from 'sinon';
import { Workspace } from '../../../../src/infrastructure/code/browser/targets/Workspace.js';
import type { LocalRepository } from '../../../../src/infrastructure/code/workspace/LocalRepository.js';
import type { Task } from '../../../../src/modules/code/domain/Session.js';

function launch(readyAfter: number, endState = 'running') {
  const calls: string[] = [];
  const start = performance.now();
  const local = {
    async debug(_key: string, request: { op: string; action?: string }) {
      calls.push(request.action ?? request.op);
      const state = performance.now() - start < readyAfter ? 'starting' : endState;
      return { id: 'test', sequence: calls.length, debug: { state } };
    },
  };
  const browser = new Workspace(
    { state: 'review', review: {}, version: 1 } as Task,
    local as unknown as LocalRepository,
    'device',
    'index.html',
    { width: 680, height: 510 },
  );
  return { browser, calls };
}

describe('Workspace browser startup', () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  });

  afterEach(() => clock.restore());

  it('allows a slow Chromium launch and only reads status while waiting', async () => {
    const { browser, calls } = launch(17_000);
    const opened = browser.open();
    await clock.tickAsync(18_000);
    await opened;
    await browser.close();
    assert.deepEqual(calls.slice(0, 2), ['open', 'start']);
    assert.ok(calls.length < 26);
    assert.ok(calls.slice(2, -1).every((action) => action === 'read'));
    assert.equal(calls.at(-1), 'close');
  });

  it('stops waiting at the adapter deadline without starting another guest', async () => {
    const { browser, calls } = launch(Infinity);
    const result = assert.rejects(browser.open(), /too long to start/);
    await clock.tickAsync(60_000);
    await result;
    await browser.close();
    assert.equal(calls.filter((action) => action === 'start').length, 1);
    assert.ok(calls.length < 70);
  });

  it('returns explicit startup failures without waiting for the deadline', async () => {
    const { browser, calls } = launch(0, 'error');
    await assert.rejects(browser.open(), /Could not start/);
    await browser.close();
    assert.deepEqual(calls, ['open', 'start', 'close']);
  });
});
