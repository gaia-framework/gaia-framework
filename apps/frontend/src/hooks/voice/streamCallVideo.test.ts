import { afterEach, expect, it, vi } from 'vitest';
import { streamCallVideo } from './streamCallVideo';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('closes a stalled encoder if the first picture never arrives', () => {
  vi.useFakeTimers();
  const video = document.createElement('video');
  video.requestVideoFrameCallback = vi.fn(() => 1);
  video.cancelVideoFrameCallback = vi.fn();
  const unavailable = vi.fn();
  const close = vi.fn();
  vi.stubGlobal('VideoEncoder', class {
    configure = vi.fn();
    close = close;
  });

  streamCallVideo(video, { fps: 30, sendFrame: vi.fn() }, false, unavailable, vi.fn());
  vi.advanceTimersByTime(5100);
  expect(unavailable).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(1);
});

function videoHarness(screen = false) {
  let output!: EncodedVideoChunkOutputCallback;
  let next!: VideoFrameRequestCallback;
  const encode = vi.fn();
  const configure = vi.fn();
  const release = vi.fn();
  const close = vi.fn();
  const sendFrame = vi.fn().mockReturnValue(true);
  const video = document.createElement('video');
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 480 } });
  video.requestVideoFrameCallback = vi.fn(fn => { next = fn; return 1; });
  video.cancelVideoFrameCallback = vi.fn();

  vi.stubGlobal('VideoFrame', class {
    timestamp: number;
    constructor(_video: HTMLVideoElement, init: VideoFrameInit) { this.timestamp = init.timestamp!; }
    close = release;
  });
  vi.stubGlobal('VideoEncoder', class {
    constructor(init: VideoEncoderInit) { output = init.output; }
    encode = encode;
    configure = configure;
    close = close;
    encodeQueueSize = 0;
  });

  const unsupported = vi.fn();
  const disconnected = vi.fn();
  const stop = streamCallVideo(video, { fps: 30, sendFrame }, screen, unsupported, disconnected);

  function tick(ms: number) {
    next(ms, { mediaTime: ms / 1000 } as VideoFrameCallbackMetadata);
  }

  function encoded(ms: number, type: EncodedVideoChunkType) {
    const data = type === 'key'
      ? [0, 0, 0, 1, 103, 66, 224, 31, 142, 0, 0, 1, 104, 9, 0, 0, 1, 101, 1]
      : [0, 0, 0, 1, 65, 1];
    output({
      byteLength: data.length, timestamp: ms * 1000, type,
      copyTo: (dest: Uint8Array) => dest.set(data),
    } as EncodedVideoChunk);
  }

  return { stop, tick, encoded, unsupported, configure, encode, release, sendFrame, close, disconnected };
}

it('reports blocked delivery separately from encoder failure', () => {
  vi.useFakeTimers();
  const { tick, encoded, sendFrame, close, unsupported, disconnected } = videoHarness();
  sendFrame.mockReturnValue(false);
  tick(0);
  encoded(0, 'key');
  vi.advanceTimersByTime(5100);
  expect(disconnected).toHaveBeenCalledOnce();
  expect(unsupported).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it('releases a camera encoder that stalls after a successful picture', () => {
  vi.useFakeTimers();
  const { tick, encoded, close, unsupported } = videoHarness();
  tick(0);
  encoded(0, 'key');
  vi.advanceTimersByTime(3000);
  tick(3000);
  encoded(3000, 'key');
  vi.advanceTimersByTime(3000);
  expect(close).not.toHaveBeenCalled();

  tick(6000);
  vi.advanceTimersByTime(2100);
  expect(unsupported).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('allows an unchanged screen to stay idle until there is another frame to encode', () => {
  vi.useFakeTimers();
  const { tick, encoded, close, unsupported } = videoHarness(true);
  tick(0);
  encoded(0, 'key');
  vi.advanceTimersByTime(60_000);
  expect(close).not.toHaveBeenCalled();

  tick(60_000);
  vi.advanceTimersByTime(5100);
  expect(unsupported).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('streams native frames at the negotiated rate, forces recovery and fences late output', () => {
  const { stop, tick, encoded, unsupported, configure, encode, release, sendFrame, close } = videoHarness();
  sendFrame.mockReturnValueOnce(false);
  expect(configure).toHaveBeenCalledWith(expect.objectContaining({
    framerate: 30, latencyMode: 'realtime', avc: { format: 'annexb' },
  }));

  tick(0);
  encoded(0, 'key');
  tick(17);
  tick(33);
  expect(encode).toHaveBeenCalledTimes(2);
  expect(encode.mock.calls[1][1]).toEqual({ keyFrame: true });
  encoded(33, 'key');
  tick(67);
  encoded(67, 'delta');
  expect(encode.mock.calls[2][1]).toEqual({ keyFrame: false });
  expect(sendFrame).toHaveBeenLastCalledWith({ h264: 'AAAAAUEB', timestampMs: 67, sequence: 2 });
  // The skipped preview frame also owns a native video buffer.
  expect(release).toHaveBeenCalledTimes(4);
  stop();
  encoded(100, 'delta');
  expect(sendFrame).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenCalledOnce();
  expect(unsupported).not.toHaveBeenCalled();
});

it('reports unsupported H.264 when browser encoding is unavailable', () => {
  vi.stubGlobal('VideoEncoder', undefined);
  const unsupported = vi.fn();

  streamCallVideo(document.createElement('video'), { fps: 60, sendFrame: vi.fn() }, false, unsupported, vi.fn());
  expect(unsupported).toHaveBeenCalledOnce();
});

it('reports unavailable if an encoder provides a key picture without in-band parameter sets', () => {
  const video = document.createElement('video');
  Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 480 } });
  video.requestVideoFrameCallback = vi.fn(() => 1);
  video.cancelVideoFrameCallback = vi.fn();
  const unsupported = vi.fn();
  const sendFrame = vi.fn();
  const close = vi.fn();
  let output!: EncodedVideoChunkOutputCallback;

  vi.stubGlobal('VideoEncoder', class {
    constructor(init: VideoEncoderInit) { output = init.output; }
    configure = vi.fn();
    close = close;
  });

  const stop = streamCallVideo(video, { fps: 60, sendFrame }, false, unsupported, vi.fn());
  output({
    byteLength: 6, timestamp: 0, type: 'key',
    copyTo: (dest: Uint8Array) => dest.set([0, 0, 0, 1, 101, 1]),
  } as EncodedVideoChunk);
  stop();

  expect(close).toHaveBeenCalledOnce();
  expect(sendFrame).not.toHaveBeenCalled();
  expect(unsupported).toHaveBeenCalledOnce();
});
