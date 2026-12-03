import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { VoiceMediaWorkerDirectory } from '../../../core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import { startVoiceMediaSupervisor } from './startVoiceMediaSupervisor.js';

describe('Supervised voice media process', () => {
  it('bounds a qualified child crash loop and leaves no child after shutdown', async () => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'gaia-voice-supervisor-'));
    const file = path.join(root, 'worker.mjs');
    const count = path.join(root, 'count');
    const sandbox = sinon.createSandbox();
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.speech.live.enabled').returns(true);
    config.getString.withArgs('voiceMedia.worker.mode').returns('supervised');
    const directory = new VoiceMediaWorkerDirectory();

    await fs.writeFile(
      file,
      `import {appendFileSync} from 'node:fs';
appendFileSync(new URL('count', import.meta.url), '1');
process.send({type:'voice-media-ready',endpoint:'ws://127.0.0.1:54321'});
setTimeout(()=>process.exit(7),150);`
    );

    const supervisor = await startVoiceMediaSupervisor(config, directory, pathToFileURL(file));

    try {
      assert.equal(directory.available, true);

      const deadline = Date.now() + 7000;

      while ((await fs.readFile(count, 'utf8')).length < 3 && Date.now() < deadline)
        await delay(50);

      await delay(400);

      assert.equal(await fs.readFile(count, 'utf8'), '111');
      assert.equal(directory.available, false);
    } finally {
      await supervisor.stop();

      sandbox.restore();

      await fs.rm(file);
      await fs.rm(count);
      await fs.rmdir(root);
    }
  }).timeout(10000);
});
