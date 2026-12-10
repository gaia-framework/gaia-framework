import assert from 'node:assert/strict';
import sinon from 'sinon';
import { Container } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import { startVoiceMediaHosting } from './startVoiceMediaHosting.js';
import { loadVoiceMediaRuntime } from './loadVoiceMediaRuntime.js';

describe('Voice hosting composition', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('does not resolve native services when voice is disabled', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    const container = new Container();
    const directory = new VoiceMediaWorkerDirectory();
    const host = await startVoiceMediaHosting(container, config, directory);

    await host.stop();

    assert.equal(directory.available, false);
    sinon.assert.notCalled(config.getString);
  });

  it('does not start media in an ordinary worker process', async () => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(true);
    config.getString.withArgs('runtime.processRole').returns('worker');

    const host = await startVoiceMediaHosting(new Container(), config, new VoiceMediaWorkerDirectory());

    await host.stop();

    sinon.assert.neverCalledWith(config.getString, 'voiceMedia.worker.mode');
  });

  for (const { name, gptLive, familiar, rollback, workerRequired } of [
    { name: 'GPT Live normally', gptLive: true, familiar: false, rollback: false, workerRequired: true },
    { name: 'GPT Live during rollback', gptLive: true, familiar: false, rollback: true, workerRequired: false },
    { name: 'Familiar on its own', gptLive: false, familiar: true, rollback: false, workerRequired: true },
    { name: 'Familiar during GPT Live rollback', gptLive: true, familiar: true, rollback: true, workerRequired: true },
  ]) {
    it(`applies the worker startup policy for ${name}`, async () => {
      const config = sandbox.createStubInstance(ConfigService);
      config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(gptLive);
      config.getOptionalBoolean.withArgs('ai.speech.live.familiar.enabled').returns(familiar);
      config.getOptionalBoolean.withArgs('voiceMedia.primaryWebSocketRollback').returns(rollback);
      config.getString.withArgs('runtime.processRole').returns('combined');
      config.getString.withArgs('voiceMedia.worker.mode').returns('external');
      config.getStringArray.withArgs('voiceMedia.worker.endpoints').returns([]);

      const host = await startVoiceMediaHosting(new Container(), config, new VoiceMediaWorkerDirectory());
      await host.stop();

      assert.equal(config.getStringArray.calledWith('voiceMedia.worker.endpoints'), workerRequired);
    });
  }

  it('reports the inline launch flag before loading any native library', async () => {
    if (typeof global.gc === 'function')
      return;

    await assert.rejects(loadVoiceMediaRuntime(), /Node --expose-gc/);
  });
});
