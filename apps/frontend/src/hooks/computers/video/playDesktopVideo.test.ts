import { afterEach, describe, expect, it, vi } from 'vitest';
import { playDesktopVideo } from './playDesktopVideo';

const record = (pts: number, key: boolean) => {
  const bytes = new Uint8Array(15);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, 3, true);
  header.setBigUint64(4, BigInt(pts), true);
  bytes[12] = key ? 0 : 1;
  return bytes;
};

describe('continuous desktop decoding', () => {
  afterEach(() => vi.unstubAllGlobals());

  function playback(bytes: Uint8Array[], initialQueueSize = 0, burst?: 'brief' | 'stalled', fps: 12 | 30 | 60 = 30) {
    const chunks: string[] = [];
    const close = vi.fn(), reset = vi.fn();
    vi.stubGlobal('EncodedVideoChunk', class {
      type: string;

      constructor(init: EncodedVideoChunkInit) { this.type = init.type; }
    });
    vi.stubGlobal('VideoDecoder', class extends EventTarget {
      state = 'configured'; decodeQueueSize = initialQueueSize;

      configure() { }

      reset() {
        reset();
        this.decodeQueueSize = 0;
      }

      decode(chunk: EncodedVideoChunk) {
        chunks.push(chunk.type);
        if (burst && chunks.length === 1) {
          this.decodeQueueSize = 4;
          if (burst === 'brief') setTimeout(() => {
            this.decodeQueueSize = 0;
            this.dispatchEvent(new Event('dequeue'));
          }, 45);
        }
      }
      close = close;
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of bytes) controller.enqueue(chunk);
        controller.close();
      }
    });
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'getContext', { value: () => ({ drawImage: vi.fn() }) });

    return { result: playDesktopVideo(stream, canvas, new AbortController().signal, vi.fn(), undefined, fps), chunks, close, reset };
  }

  it.each(['canvas', 'decoder'])('releases the response body after %s initialization fails', async failing => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'getContext', { value: () => failing === 'canvas' ? null : {} });
    vi.stubGlobal('VideoDecoder', class {
      constructor() {
        throw new Error('Decoder unavailable');
      }
    });

    await expect(playDesktopVideo(stream, canvas, new AbortController().signal, vi.fn())).rejects.toThrow(/unavailable/i);
    expect(cancel).toHaveBeenCalledOnce();
    expect(stream.locked).toBe(false);
  });

  it('handles split records, ignores deltas before a keyframe and bounds the decoder queue', async () => {
    const key = record(1, true);
    const { result, chunks, reset, close } = playback([record(0, false), key.slice(0, 3), key.slice(3, 13), key.slice(13), record(2, false)], 4);
    await result;
    expect(chunks).toEqual(['key', 'delta']);
    expect(reset).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it('preserves dependent frames when a short decoder stall spans several frame intervals', async () => {
    const { result, chunks, reset } = playback([record(0, true), record(1, false), record(2, false)], 0, 'brief');
    await result;
    expect(chunks).toEqual(['key', 'delta', 'delta']);
    expect(reset).not.toHaveBeenCalled();
  });

  it('admits a four-frame burst at 60 fps within the same time budget as 30 fps', async () => {
    const { result, chunks, reset } = playback([record(0, true), record(1, false)], 4, undefined, 60);
    await result;
    expect(chunks).toEqual(['key', 'delta']);
    expect(reset).not.toHaveBeenCalled();
  });

  it('abandons a persistently full decoder and recovers at the next keyframe', async () => {
    const { result, chunks, reset } = playback([record(0, true), record(1, false), record(2, false), record(3, true)], 0, 'stalled');
    await result;
    expect(chunks).toEqual(['key', 'key']);
    expect(reset).toHaveBeenCalledOnce();
  });

  it('resumes the same viewer at the first keyframe from a renewed encoder', async () => {
    const { result, chunks, reset } = playback([record(9, true), record(10, false), record(0, true), record(1, false)]);
    await result;
    expect(chunks).toEqual(['key', 'delta', 'key', 'delta']);
    expect(reset).toHaveBeenCalledOnce();
  });

  it('waits for a new keyframe when a transport drops a reference frame', async () => {
    const { result, chunks } = playback([record(0, true), record(2, false), record(3, false), record(4, true), record(5, false)]);
    await result;
    expect(chunks).toEqual(['key', 'key', 'delta']);
  });

  it('closes the decoder on an oversized frame and when playback leaves the live edge', async () => {
    const oversized = record(0, true);
    new DataView(oversized.buffer).setUint32(0, 300_000, true);
    for (const data of [[oversized], [record(0, true), record(120, false)]]) {
      const { result, close } = playback(data);
      await expect(result).rejects.toThrow();
      expect(close).toHaveBeenCalledOnce();
    }
  });
});
