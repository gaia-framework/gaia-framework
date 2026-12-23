import 'reflect-metadata';
import sinon from 'sinon';
import { runSubagentDispatchLoop } from './startSubagentDispatchHost.js';

describe('Subagent wake scheduling', () => {
  it('coalesces hints during an active sweep, never overlaps, and retains the periodic repair', async () => {
    const clock = sinon.useFakeTimers();
    let wake!: () => void;
    let release!: () => void;
    const unsubscribe = sinon.stub();
    const dispatchPending = sinon.stub().onFirstCall().returns(new Promise<void>(resolve => { release = resolve; }))
      .onSecondCall().resolves();
    const dispatchAvailable = sinon.stub().resolves();
    const host = runSubagentDispatchLoop({
      dispatchPending, dispatchAvailable, onDispatchRequested(listener) { wake = listener; return unsubscribe; }
    }, { warn: sinon.stub() });
    try {
      wake();
      wake();
      await clock.tickAsync(50);
      sinon.assert.notCalled(dispatchAvailable);
      release();
      await clock.tickAsync(30);
      sinon.assert.calledOnce(dispatchAvailable);
      await clock.tickAsync(2_000);
      sinon.assert.calledTwice(dispatchPending);
      wake();
      await host.stop();
      await clock.tickAsync(3_000);
      sinon.assert.calledOnce(unsubscribe);
      sinon.assert.calledOnce(dispatchAvailable);
      sinon.assert.calledTwice(dispatchPending);
    } finally {
      clock.restore();
    }
  });
});
