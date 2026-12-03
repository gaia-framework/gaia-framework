import { afterEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionAudioQueue, replayTranscriptionAudio } from './TranscriptionAudio';
import { floatTo16BitPCM } from './audioUtils';

describe('transcription PCM pipeline', () => {
  afterEach(() => vi.useRealTimers());
  it('produces little-endian signed PCM16 with clipping', () => {
    expect(Array.from(floatTo16BitPCM(new Float32Array([-2, 0, 2])))).toEqual([0, 128, 0, 0, 255, 127]);
  });
  it('serializes batches and flushes a remaining partial batch', async () => {
    const sent: Uint8Array[] = []; const queue = new TranscriptionAudioQueue(24000, audio => sent.push(audio));
    queue.add(new Float32Array(2400).fill(-1)); queue.add(new Float32Array(2400).fill(1)); queue.add(new Float32Array(10));
    await queue.flush();
    expect(sent.map(chunk => chunk.length)).toEqual([4800, 4800, 20]);
    expect(Array.from(sent[0].slice(0, 2))).toEqual([0, 128]);
    expect(Array.from(sent[1].slice(0, 2))).toEqual([255, 127]);
  });
  it('does not send queued capture after cancellation', async () => {
    const send = vi.fn(); const queue = new TranscriptionAudioQueue(24000, send);
    queue.add(new Float32Array(2400)); queue.cancel(); await queue.flush(); expect(send).not.toHaveBeenCalled();
  });
  it('reports asynchronous sending failures immediately and stops later chunks', async () => {
    const send = vi.fn(() => { throw new Error('Socket closed'); }); const failure = vi.fn();
    const queue = new TranscriptionAudioQueue(24000, send, failure);
    queue.add(new Float32Array(2400));
    await expect(queue.flush()).rejects.toThrow('Socket closed');
    expect(failure).toHaveBeenCalledTimes(1);
    queue.add(new Float32Array(2400)); expect(send).toHaveBeenCalledTimes(1);
  });
  it('paces file replay and interrupts pending waits on cancellation', async () => {
    vi.useFakeTimers(); const send = vi.fn(); const controller = new AbortController();
    const replay = replayTranscriptionAudio(new Uint8Array(14400), send, controller.signal);
    expect(send).toHaveBeenCalledTimes(1); await vi.advanceTimersByTimeAsync(100); expect(send).toHaveBeenCalledTimes(2);
    controller.abort(); await replay; expect(send).toHaveBeenCalledTimes(2);
  });
});
