// A network read can deliver several dependent VP8 frames in a single browser task.
function waitForDequeue(decoder: VideoDecoder, signal: AbortSignal, maxWaitMs: number): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      decoder.removeEventListener('dequeue', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, maxWaitMs);
    decoder.addEventListener('dequeue', finish, { once: true });
    signal.addEventListener('abort', finish, { once: true });
  });
}

/** Decode the bounded VP8 frame stream as it arrives. Each record uses the 12-byte IVF frame header. */
class DesktopFrameReader {
  private pending: Uint8Array<ArrayBufferLike> = new Uint8Array(0);

  *read(chunk: Uint8Array) {
    if (chunk.length + this.pending.length > 2_097_152) throw new Error('Desktop stream backlog');
    const buffer = new Uint8Array(this.pending.length + chunk.length);
    buffer.set(this.pending);
    buffer.set(chunk, this.pending.length);
    const header = new DataView(buffer.buffer);
    let offset = 0;
    while (buffer.length - offset >= 12) {
      const size = header.getUint32(offset, true);
      if (size < 3 || size > 262144) throw new Error('Invalid desktop frame');
      if (buffer.length - offset < 12 + size) break;
      const pts = Number(header.getBigUint64(offset + 4, true));
      const data = buffer.subarray(offset + 12, offset + 12 + size);
      offset += size + 12;
      yield { pts, data };
    }
    this.pending = buffer.slice(offset);
  }
}

export async function playDesktopVideo(stream: ReadableStream<Uint8Array>, canvas: HTMLCanvasElement,
  signal: AbortSignal, onPaint: () => void, onFrame?: () => void, fps: 12 | 30 | 60 = 12): Promise<void> {
  const reader = stream.getReader();
  try {
    await decodeDesktopFrames(reader, canvas, signal, onPaint, onFrame, fps);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The transport may already have failed or been aborted.
    } finally {
      reader.releaseLock();
    }
  }
}

async function decodeDesktopFrames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  onPaint: () => void,
  onFrame: (() => void) | undefined,
  fps: 12 | 30 | 60,
): Promise<void> {
  signal.throwIfAborted();
  // Present a complete desktop frame at the browser's compositor boundary. A front-buffer
  // canvas can tear across stationary text while the next decoded frame is being drawn.
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas unavailable');
  // Give 60 fps the same 133 ms of queue capacity as four frames at 30 fps.
  const maxQueuedFrames = fps === 60 ? 8 : 4;
  let failure: Error | undefined, painted = false;
  const cancel = () => { void reader.cancel().catch(() => { }); };
  const decoder = new VideoDecoder({
    output(frame) {
      try {
        if (signal.aborted) return;
        if (frame.displayWidth !== 1280 || frame.displayHeight !== 800) throw new Error('Unexpected desktop size');
        ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
        onFrame?.();
        if (!painted) {
          painted = true;
          onPaint();
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error('Desktop paint failed');
        cancel();
      }
      finally { frame.close(); }
    },
    error(error) {
      failure = error;
      cancel();
    },
  });
  const configure = () => decoder.configure({ codec: 'vp8', codedWidth: 1280, codedHeight: 800, optimizeForLatency: true });
  const frames = new DesktopFrameReader();
  let previousPts: number | undefined, firstPts: number | undefined, firstAt = 0, synchronized = false;
  const reset = () => {
    decoder.reset();
    configure();
    synchronized = false;
  };
  const checkTiming = (pts: number, key: boolean) => {
    const now = performance.now();
    // Credential renewal can restart the guest encoder at zero on the same authorized stream.
    if (key && previousPts !== undefined && pts < previousPts) {
      reset();
      firstPts = undefined;
    }
    if (firstPts === undefined) {
      firstPts = pts;
      firstAt = now;
    }
    if (!Number.isSafeInteger(pts) || Math.abs(now - firstAt - (pts - firstPts) * 1000 / fps) > 1000) {
      throw new Error('Reconnecting at the live edge');
    }
  };
  const submit = (pts: number, key: boolean, data: Uint8Array<ArrayBuffer>) => {
    if (decoder.decodeQueueSize >= maxQueuedFrames) reset();
    // Interframes can depend on a frame dropped by a saturated relay.
    if (previousPts !== undefined && pts !== previousPts + 1) synchronized = false;
    previousPts = pts;
    if (key) synchronized = true;
    if (synchronized) decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Math.round(pts * 1e6 / fps), data }));
  };
  const decodeStream = async () => {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (failure) throw failure;
      if (done) break;
      for (const { pts, data } of frames.read(value)) {
        const key = (data[0] & 1) === 0;
        checkTiming(pts, key);
        if (decoder.decodeQueueSize >= maxQueuedFrames && synchronized && !key) {
          // A brief decoder stall can otherwise discard a full second of good reference frames.
          await waitForDequeue(decoder, signal, 125);
          signal.throwIfAborted();
          if (failure) throw failure;
        }
        submit(pts, key, data);
      }
    }
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    configure();
    await decodeStream();
  } finally {
    signal.removeEventListener('abort', cancel);
    if (decoder.state !== 'closed') decoder.close();
  }
}
