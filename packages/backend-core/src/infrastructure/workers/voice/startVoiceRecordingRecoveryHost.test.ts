import assert from 'node:assert/strict';
import sinon from 'sinon';
import { GaiaVoiceRecordingService } from '../../../core/infrastructure/services/voice/recordings/GaiaVoiceRecordingService.js';
import { startVoiceRecordingRecoveryHost } from './startVoiceRecordingRecoveryHost.js';

describe('API-local voice recording recovery host', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const logger = () => ({
    info: sandbox.stub(),
    debug: sandbox.stub(),
    error: sandbox.stub(),
    warn: sandbox.stub()
  });

  it('serializes local recovery and aborts/drains its current pass during process shutdown', async () => {
    const clock = sandbox.useFakeTimers();
    const recordings = sandbox.createStubInstance(GaiaVoiceRecordingService);
    let finish!: () => void;
    recordings.recover.callsFake(async (_now, signal) => {
      await new Promise<void>(resolve => {
        finish = resolve;
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });

      return { recovered: 1, failed: 0 };
    });
    const host = startVoiceRecordingRecoveryHost(recordings, logger());

    await clock.tickAsync(45_000);

    sinon.assert.calledOnce(recordings.recover);

    finish();

    await clock.tickAsync(15_000);

    sinon.assert.calledTwice(recordings.recover);

    await host.stop();
    await clock.tickAsync(60_000);

    sinon.assert.calledTwice(recordings.recover);

    assert(recordings.recover.secondCall.args[1]?.aborted);
  });

  it('keeps admission-independent cleanup available after a recoverable storage failure', async () => {
    const clock = sandbox.useFakeTimers();
    const recordings = sandbox.createStubInstance(GaiaVoiceRecordingService);
    recordings.recover.onFirstCall().rejects(new Error('private storage detail'));
    recordings.recover.resolves({ recovered: 1, failed: 0 });
    const log = logger();
    const host = startVoiceRecordingRecoveryHost(recordings, log);

    await clock.tickAsync(15_000);
    await host.stop();

    sinon.assert.calledTwice(recordings.recover);
    sinon.assert.calledOnce(log.warn);

    assert(!JSON.stringify(log.warn.firstCall.args).includes('private storage detail'));
  });
});
