import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeVoiceWav } from './VoiceWavEncoder.js';

describe('Voice WAV encoding worker', () => {
  it('rejects a partial PCM sample without poisoning later encoding and preserves a complete long stereo segment', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gaia-wav-worker-test-'));

    try {
      await fs.writeFile(path.join(directory, 'output.pcm'), Buffer.from([1]));

      await assert.rejects(encodeVoiceWav(directory, 1), /encoding failed/);

      const input = Buffer.alloc(60_000 * 48);
      const output = Buffer.alloc(input.length);
      input.writeInt16LE(-1234);
      input.writeInt16LE(2345, input.length - 2);
      output.writeInt16LE(3210);
      output.writeInt16LE(-4567, output.length - 2);

      await Promise.all([
        fs.writeFile(path.join(directory, 'input.pcm'), input),
        fs.writeFile(path.join(directory, 'output.pcm'), output)
      ]);

      const { wav, samples } = await encodeVoiceWav(directory, 2);

      assert.equal(samples, 1_440_000);
      assert.equal(wav.length, 5_760_044);
      assert.equal(wav.readUInt16LE(22), 2);
      assert.equal(wav.readInt16LE(44), -1234);
      assert.equal(wav.readInt16LE(46), 3210);
      assert.equal(wav.readInt16LE(wav.length - 4), 2345);
      assert.equal(wav.readInt16LE(wav.length - 2), -4567);
    } finally {
      await fs.rm(path.join(directory, 'input.pcm'), { force: true });
      await fs.rm(path.join(directory, 'output.pcm'), { force: true });
      await fs.rmdir(directory);
    }
  });
});
