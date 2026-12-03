import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import { assertSocketAuthorized } from '../../../../src/shared/runtime/assertSocketAuthorized.js';
import { SocketAuthorizationError } from '../../../../src/shared/types/SocketAuthorizationError.js';
import type { SocketWrapper } from '../../../../src/shared/types/SocketWrapper.js';

describe('Socket authority dependency recovery', () => {
  const socket = (assertAuthorized: () => Promise<void>) => ({ assertAuthorized } as SocketWrapper);

  it('waits through repeated dependency failures but never retries a revoked authority', async () => {
    let checks = 0;
    await assertSocketAuthorized(socket(async () => { if (++checks < 4) throw new SocketAuthorizationError('unavailable'); }), Date.now() + 1500);
    assert.equal(checks, 4);
    checks = 0;
    await assert.rejects(assertSocketAuthorized(socket(async () => { checks++; throw new SocketAuthorizationError('rejected'); }), Date.now() + 1000),
      error => error instanceof SocketAuthorizationError && error.reason === 'rejected');
    assert.equal(checks, 1);
  });

  it('bounds a hung authority lookup and ignores its late success', async () => {
    let authorize!: () => void;
    const check = new Promise<void>(resolve => { authorize = resolve; });
    await assert.rejects(assertSocketAuthorized(socket(() => check), Date.now() + 35), SocketAuthorizationError);
    authorize();
  });

  it('honors cancellation while waiting for an authority dependency to recover', async () => {
    const controller = new AbortController();
    const check = sinon.stub().rejects(new SocketAuthorizationError('unavailable'));
    const result = assert.rejects(assertSocketAuthorized(socket(check), Date.now() + 1000, controller.signal), /cancelled/);
    await delay(10);
    controller.abort(new Error('cancelled'));
    await result;
    sinon.assert.calledOnce(check);
  });
});
