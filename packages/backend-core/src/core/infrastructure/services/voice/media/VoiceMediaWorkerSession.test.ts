import assert from 'node:assert/strict';
import sinon from 'sinon';
import WebSocket from 'ws';
import { VoiceMediaWorkerSession, type MediaAdmission } from './VoiceMediaWorkerSession.js';

describe('Voice media lease observations', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const admission: MediaAdmission = {
    version: 1, type: 'start', sessionId: 'session', userId: 'owner', ownerId: 'worker',
    generation: 1, mediaGeneration: 1, epoch: 1, transport: 'websocket',
    model: 'gpt-live-1.1', voice: 'marin', history: [], instructions: 'private'
  };

  for (const outcome of ['denied', 'error'] as const) {
    it('ignores a late lease ' + outcome + ' after a normal hang-up', async () => {
      const clock = sandbox.useFakeTimers();
      const observe = sandbox.stub();
      const authorize = sandbox.stub().callsFake(() => new Promise<boolean>((resolve, reject) => {
        setTimeout(() => outcome === 'error' ? reject(new Error('late')) : resolve(false), 500);
      }));
      const worker = new VoiceMediaWorkerSession(admission, sandbox.createStubInstance(WebSocket),
        sandbox.createStubInstance(WebSocket), authorize, sandbox.stub(), undefined, observe);
      await clock.tickAsync(4001);
      sinon.assert.calledOnce(authorize);
      await worker.close();
      await clock.tickAsync(1000);
      sinon.assert.notCalled(observe);
      assert.equal(clock.countTimers(), 0);
    });
  }

  for (const outcome of ['timeout', 'denied', 'error'] as const) {
    it('observes ' + outcome + ' without renewing or retiring the channel twice', async () => {
      const clock = sandbox.useFakeTimers();
      const control = sandbox.createStubInstance(WebSocket);
      const audio = sandbox.createStubInstance(WebSocket);
      const authorize = sandbox.stub().resolves(outcome === 'timeout');
      const retired = sandbox.stub();
      const observe = sandbox.stub();

      if (outcome === 'error')
        authorize.rejects(new Error('private'));

      const worker = new VoiceMediaWorkerSession(admission, control, audio, authorize, retired, undefined, observe);
      await clock.tickAsync(3999);
      sinon.assert.notCalled(retired);
      await clock.tickAsync(1);
      if (outcome === 'timeout') {
        await clock.tickAsync(2000);
        sinon.assert.notCalled(retired);
        await clock.tickAsync(1000);
      }

      sinon.assert.calledOnce(retired);
      await worker.close();
      sinon.assert.calledOnce(authorize);
      sinon.assert.calledOnceWithExactly(observe, 'voice.worker.lease', sinon.match({ status: outcome }));
      assert.doesNotMatch(JSON.stringify(observe.args), /private|sessionId|userId/);
      sinon.assert.calledOnce(control.close);
      sinon.assert.calledOnce(audio.close);
      assert.equal(clock.countTimers(), 0);
    });
  }
});
