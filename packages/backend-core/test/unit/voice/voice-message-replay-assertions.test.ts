import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { assessOriginalMessageReplay, summarizeOriginalMessageReplays } from '../../acceptance/voice/support/voice-message-replay-assertions.ts';

function fixture(status = 'partial') {
  const wav = Buffer.alloc(48);
  wav.write('RIFF'); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
  wav.writeUInt32LE(4, 40); wav.writeInt16LE(100, 44);
  return {
    entry: { index: 1, revision: 2 }, wav,
    clip: {
      scope: 'message', revision: 2, status, media: { url: 'https://fixture.invalid/audio' },
      coverage: { startSample: 0, endSample: 2, gaps: status === 'partial' ? [{ startSample: 1, endSample: 2 }] : [] }
    }
  };
}

test('partial original audio passes replay while retaining incomplete coverage', () => {
  const { entry, clip, wav } = fixture();
  const result = assessOriginalMessageReplay(entry, clip, wav);
  assert.equal(result.replayable, true);
  assert.equal(result.gaps.length, 1);
  assert.deepEqual(summarizeOriginalMessageReplays([result]), {
    replay: 'passed', complete: 0, partial: 1, allClipsFullyCovered: false,
    speechCompleteness: 'Not established by replay availability or timestamp coverage'
  });
});

test('complete clip validates its actual original WAV', () => {
  const { entry, clip, wav } = fixture('available');
  assert.equal(summarizeOriginalMessageReplays([assessOriginalMessageReplay(entry, clip, wav)]).allClipsFullyCovered, true);
});

test('missing or corrupt media and stale revisions cannot pass replay', () => {
  const { entry, clip, wav } = fixture();
  assert.throws(() => assessOriginalMessageReplay(entry, clip));
  assert.throws(() => assessOriginalMessageReplay(entry, clip, Buffer.alloc(48)));
  assert.throws(() => assessOriginalMessageReplay({ ...entry, revision: 3 }, clip, wav));
  assert.throws(() => assessOriginalMessageReplay(entry, { ...clip, media: undefined }, wav));
  assert.throws(() => assessOriginalMessageReplay(entry, { ...clip, coverage: { ...clip.coverage, endSample: 4 } }, wav));
});

test('available status cannot hide a gap', () => {
  const { entry, clip, wav } = fixture();
  assert.throws(() => assessOriginalMessageReplay(entry, { ...clip, status: 'available' }, wav));
});

test('unavailable or empty sets cannot pass replay', () => {
  assert.throws(() => summarizeOriginalMessageReplays([]));
  const { entry, clip } = fixture('unavailable');
  const result = assessOriginalMessageReplay(entry, clip);
  assert.equal(result.replayable, false);
  assert.throws(() => summarizeOriginalMessageReplays([result]));
});
