import { parentPort } from 'node:worker_threads';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

const TRACK_LIMIT = 60_000 * 48;

function readTrack(directory: string, name: string): Buffer {
  try {
    const file = path.join(directory, name);
    const stat = lstatSync(file);

    if (!stat.isFile() || stat.size > TRACK_LIMIT || stat.size % 2)
      throw new Error('Invalid voice recording track');

    return readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return Buffer.alloc(0);

    throw error;
  }
}

/** Synchronous bounded PCM conversion runs only in this worker, never on the accepting socket loop. */
parentPort?.on('message', (job: { directory: string; channels: 1 | 2 }) => {
  try {
    if (typeof job.directory !== 'string' || ![1, 2].includes(job.channels))
      throw new Error('Invalid encoding job');

    const output = readTrack(job.directory, 'output.pcm');
    const input = job.channels === 2 ? readTrack(job.directory, 'input.pcm') : Buffer.alloc(0);
    const samples = Math.max(input.length, output.length) / 2;
    const bytes = new ArrayBuffer(44 + samples * 2 * job.channels);
    const wav = Buffer.from(bytes);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(job.channels, 22);
    wav.writeUInt32LE(24_000, 24);
    wav.writeUInt32LE(48_000 * job.channels, 28);
    wav.writeUInt16LE(2 * job.channels, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(wav.length - 44, 40);

    for (let sample = 0; sample < samples; sample++) {
      const offset = 44 + sample * 2 * job.channels;

      if (job.channels === 2 && sample * 2 < input.length)
        wav.writeInt16LE(input.readInt16LE(sample * 2), offset);
      if (sample * 2 < output.length)
        wav.writeInt16LE(output.readInt16LE(sample * 2), offset + (job.channels - 1) * 2);
    }

    parentPort!.postMessage({ bytes, samples }, [bytes]);
  } catch {
    parentPort!.postMessage({ error: 'Voice WAV encoding failed' });
  }
});
