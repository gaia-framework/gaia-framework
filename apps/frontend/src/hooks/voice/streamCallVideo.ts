import type { VoiceH264Frame } from '@gaia-framework/browser-sdk';

const VIDEO_STALL_MS = 5000;

export interface CameraStreamOptions {
  fps: number;
  sendFrame: (frame: VoiceH264Frame) => boolean;
}

// Some browsers expose the processor only inside a worker. In that case
// stay on the native video element's frame callback, independent of React.
type TrackProcessor = new (init: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};

function cameraReader(video: HTMLVideoElement) {
  const { MediaStreamTrackProcessor } = window as Window & { MediaStreamTrackProcessor?: TrackProcessor };
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  if (!MediaStreamTrackProcessor || !track) return;

  try {
    return new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  } catch {
    return undefined;
  }
}

// Some encoders advertise AVC but emit out-of-band parameter sets. A receiver
// joining after a dropped frame must be able to decode the next IDR on its own.
function independentPicture(bytes: Uint8Array): boolean {
  let sps = false;
  let pps = false;
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] || bytes[i + 1] || bytes[i + 2] !== 1) continue;

    const type = bytes[i + 3] & 31;
    if (type === 7) sps = bytes[i + 4] === 66 && bytes[i + 6] <= 31;
    if (type === 8) pps = sps;
    if (type === 5) return sps && pps;
  }

  return false;
}

function base64(bytes: Uint8Array) {
  let binary = '';

  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCodePoint(...bytes.subarray(i, i + 8192));

  return btoa(binary);
}

function settings(video: HTMLVideoElement, fps: number, screen: boolean): VideoEncoderConfig {
  // Keep level 3.1's macroblock budget even on portrait or square sources.
  const { videoWidth: width, videoHeight: height } = video;
  const side = screen ? (fps > 30 ? 840 : 1280) : 640;
  const scale = Math.min(1, side / Math.max(width, height),
    Math.sqrt(256 * Math.min(3456, 102000 / fps) / (width * height)));
  const dimension = (value: number) => Math.max(2, 2 * Math.floor(value * scale / 2));

  return {
    codec: 'avc1.42E01F',
    avc: { format: 'annexb' },
    width: dimension(width),
    height: dimension(height),
    framerate: fps,
    bitrate: fps > 30 ? 1_200_000 : 800_000,
    latencyMode: 'realtime',
  };
}

/** Encode directly from the native preview. Never let the encoder collect a
 * backlog or send a predictive frame whose reference was dropped. */
export function streamCallVideo(
  video: HTMLVideoElement,
  { fps, sendFrame }: CameraStreamOptions,
  screen: boolean,
  unsupported: () => void,
  disconnected: () => void,
) {
  let active = true;
  let encoder: VideoEncoder | undefined;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  let callback: number | undefined;
  let sequence = 0;
  let needsKey = true;
  let nextFrame = 0;
  let lastKey = -Infinity;
  let sendBlocked = false;
  const interval = 1000 / fps;
  // A camera should keep producing pictures. A screen can remain static
  // indefinitely, so only watch it while waiting for encoded output.
  let watchdog: number | undefined = watchProgress();

  function watchProgress() {
    return window.setTimeout(() => {
      if (!active) return;
      close();
      if (sendBlocked) disconnected();
      else unsupported();
    }, VIDEO_STALL_MS);
  }

  function close() {
    if (!active) return;
    active = false;
    window.clearTimeout(watchdog);
    void reader?.cancel().catch(() => undefined);
    if (callback !== undefined) video.cancelVideoFrameCallback(callback);
    if (encoder && encoder.state !== 'closed') encoder.close();
  }

  function unavailable() {
    if (!active) return;

    close();
    unsupported();
  }

  function output(chunk: EncodedVideoChunk) {
    if (!active || document.hidden) return;

    const key = chunk.type === 'key';
    const number = sequence++;
    if (needsKey && !key) return;
    if (chunk.byteLength > 128 * 1024) {
      if (key) unavailable();
      else needsKey = true;
      return;
    }

    try {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      if (key && !independentPicture(bytes)) return unavailable();

      const sent = sendFrame({
        h264: base64(bytes), timestampMs: Math.round(chunk.timestamp / 1000), sequence: number,
      });
      needsKey = !sent;
      sendBlocked = !sent;
      if (sent) {
        window.clearTimeout(watchdog);
        watchdog = screen ? undefined : watchProgress();
      }
    } catch {
      unavailable();
    }
  }

  function encode(frame: VideoFrame) {
    try {
      if (!active || document.hidden || !encoder || encoder.encodeQueueSize >= 2) return;

      const timestamp = frame.timestamp / 1000;
      if (timestamp + interval * 0.3 < nextFrame) return;

      nextFrame = Math.max(nextFrame + interval, timestamp + interval * 0.6);
      const keyFrame = needsKey || timestamp - lastKey >= 500;
      if (keyFrame) lastKey = timestamp;
      watchdog ??= watchProgress();
      encoder.encode(frame, { keyFrame });
    } finally {
      frame.close();
    }
  }

  async function captureTrack(source: ReadableStreamDefaultReader<VideoFrame>) {
    try {
      while (active) {
        const { value, done } = await source.read();
        if (done) break;
        encode(value);
      }
      if (active) unavailable();
    } catch {
      unavailable();
    }
  }

  function capturePreview(_now: number, metadata: VideoFrameCallbackMetadata) {
    if (!active || document.hidden) return;

    try {
      encode(new VideoFrame(video, { timestamp: Math.round(metadata.mediaTime * 1_000_000) }));
      callback = video.requestVideoFrameCallback(capturePreview);
    } catch {
      unavailable();
    }
  }

  async function start() {
    try {
      const config = settings(video, fps, screen);
      // Small camera frames can start immediately in software while probing
      // a cold hardware encoder can stall the first picture for seconds.
      if (typeof VideoEncoder.isConfigSupported === 'function') {
        const software = { ...config, hardwareAcceleration: 'prefer-software' as const };
        const support = await VideoEncoder.isConfigSupported(software).catch(() => undefined);
        if (!active) return;
        if (support?.supported) config.hardwareAcceleration = software.hardwareAcceleration;
      }

      encoder = new VideoEncoder({ output, error: unavailable });
      encoder.configure(config);
      reader = cameraReader(video);
      if (reader) void captureTrack(reader);
      else callback = video.requestVideoFrameCallback(capturePreview);
    } catch {
      unavailable();
    }
  }

  void start();
  return close;
}
