import assert from 'node:assert/strict';
import sinon from 'sinon';
import { LocalSocketInvocationRouter } from '../../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import { readWorkspaceCommandJournal } from '../../../../src/shared/runtime/workspaces/readWorkspaceCommandJournal.js';
import { SocketAuthorizationError } from '../../../../src/shared/types/SocketAuthorizationError.js';

describe('readWorkspaceCommandJournal', () => {
  let router: sinon.SinonStubbedInstance<LocalSocketInvocationRouter>;

  beforeEach(() => {
    router = sinon.createStubInstance(LocalSocketInvocationRouter);
    router.isConnected.resolves(true);
  });
  afterEach(() => sinon.restore());

  it('reconnects and retries transient journal reads without dispatching the action', async () => {
    router.isConnected.onFirstCall().resolves(false);
    router.invoke.onFirstCall().rejects(new Error('route reconnecting'));
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: 'hash' });

    assert.deepEqual(await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'),
      { status: 'completed', requestHash: 'hash' });
    sinon.assert.calledTwice(router.invoke);
    for (const call of router.invoke.getCalls()) {
      assert.equal(call.args[0].action, 'command_status');
      assert.deepEqual(call.args[0].payload, { commandId: 'original', requestHash: 'hash' });
    }
  });

  it('waits for a matching running claim to finish without executing it again', async () => {
    router.invoke.onFirstCall().resolves({ status: 'running', requestHash: 'hash' });
    router.invoke.onSecondCall().resolves({ status: 'completed', requestHash: 'hash', response: { id: 'original' } });
    assert.equal((await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'))?.status, 'completed');
    sinon.assert.calledTwice(router.invoke);
  });

  it('bounds unavailable journal retries and never mistakes unavailability for non-execution', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date'] });
    router.invoke.callsFake(async () => { clock.tick(5_000); throw new Error('disconnected'); });
    assert.equal(await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'), undefined);
    sinon.assert.calledThrice(router.invoke);
  });

  it('does not exhaust recovery after three fast failures while the connection is still recovering', async () => {
    router.invoke.rejects(new Error('dependency unavailable'));
    router.invoke.onCall(3).resolves({ status: 'completed', requestHash: 'hash' });
    assert.equal((await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'))?.status, 'completed');
    assert.equal(router.invoke.callCount, 4);
    assert(router.invoke.getCalls().every(call => call.args[0].action === 'command_status'));
  });

  it('does not keep querying rejected workspace authority or treat it as an absent command', async () => {
    router.invoke.rejects(new SocketAuthorizationError('rejected'));
    assert.equal(await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'), undefined);
    sinon.assert.calledOnce(router.invoke);
  });

  it('bounds a journal transport that ignores its own timeout and cancellation', async function () {
    this.timeout(20_000);
    router.invoke.returns(new Promise(() => undefined));
    const started = Date.now();
    assert.equal(await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'), undefined);
    assert(Date.now() - started >= 14_900);
    assert(Date.now() - started < 17_000);
    assert(router.invoke.getCalls().every(call => call.args[0].abortSignal?.aborted));
  });

  for (const state of [{ status: 'not_found' }, { status: 'outcome_unknown', requestHash: 'hash' },
    { status: 'running', requestHash: 'different' }]) {
    it(`returns ${state.status}/${state.requestHash ?? 'no claim'} without retrying an action`, async () => {
      router.invoke.resolves(state);
      assert.deepEqual(await readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash'), state);
      sinon.assert.calledOnce(router.invoke);
    });
  }

  it('propagates cancellation before journal dispatch', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await assert.rejects(readWorkspaceCommandJournal(router, 'workspace', 'original', 'hash', controller.signal), /cancelled/);
    sinon.assert.notCalled(router.invoke);
  });
});
