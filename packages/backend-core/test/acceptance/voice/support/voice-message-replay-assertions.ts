import assert from 'node:assert/strict';

export interface OriginalMessageEntry {
  index: number;
  revision: number;
}
export interface OriginalMessageCoverage {
  startSample: number;
  endSample: number;
  gaps: readonly { startSample: number; endSample: number }[];
}
export interface OriginalMessageClip {
  scope: string;
  revision: number;
  status: string;
  reason?: string;
  media?: { url?: string };
  coverage?: OriginalMessageCoverage;
}
export interface OriginalMessageReplay {
  entryIndex: number;
  status: string;
  reason: string | undefined;
  replayable: boolean;
  samples: number;
  gaps: OriginalMessageCoverage['gaps'];
}

/** A playable original clip and complete source coverage are separate assertions. */
export function assessOriginalMessageReplay(entry: OriginalMessageEntry, clip: OriginalMessageClip, wav?: unknown): OriginalMessageReplay {
  assert.equal(clip.scope, 'message');
  assert.equal(clip.revision, entry.revision);

  const replayable = ['available', 'partial'].includes(clip.status);

  if (replayable) {
    assert(clip.media?.url && Buffer.isBuffer(wav), 'Replayable original clip requires downloadable media');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.toString('ascii', 36, 40), 'data');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert(clip.coverage && clip.coverage.endSample > clip.coverage.startSample);
    assert.equal((wav.length - 44) / 2, clip.coverage.endSample - clip.coverage.startSample);

    if (clip.status === 'available')
      assert.equal(clip.coverage.gaps.length, 0, 'Complete coverage cannot contain missing ranges');
  }

  return {
    entryIndex: entry.index,
    status: clip.status,
    reason: clip.reason,
    replayable,
    samples: clip.coverage ? clip.coverage.endSample - clip.coverage.startSample : 0,
    gaps: clip.coverage?.gaps ?? []
  };
}

export function summarizeOriginalMessageReplays(clips: readonly OriginalMessageReplay[]) {
  assert(clips.some(clip => clip.replayable), 'At least one original message clip must be replayable');

  return {
    replay: 'passed',
    complete: clips.filter(clip => clip.status === 'available').length,
    partial: clips.filter(clip => clip.status === 'partial').length,
    allClipsFullyCovered: clips.every(clip => clip.status === 'available'),
    speechCompleteness: 'Not established by replay availability or timestamp coverage'
  };
}
