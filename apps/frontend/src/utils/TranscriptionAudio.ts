import { floatTo16BitPCM, resampleBuffer } from './audioUtils';

export async function captureTranscriptionAudio(send: (audio: Uint8Array) => void, signal: AbortSignal, onError: (error: unknown) => void): Promise<{ stop: () => Promise<void> }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); throw new Error('Capture cancelled.'); }
  let context: AudioContext;
  try { context = new AudioContext({ sampleRate: 24_000 }); }
  catch (error) { stream.getTracks().forEach(track => track.stop()); throw error; }
  const queue = new TranscriptionAudioQueue(context.sampleRate, send, error => { onError(error); cancel(); });
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let stopped = false;
  const cleanup = async () => {
    source?.disconnect(); node?.disconnect(); stream.getTracks().forEach(track => track.stop());
    if (context.state !== 'closed') await context.close();
  };
  const cancel = () => { stopped = true; queue.cancel(); void cleanup(); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await context.audioWorklet.addModule('/processor.js');
    if (signal.aborted) throw new Error('Capture cancelled.');
    node = new AudioWorkletNode(context, 'record-processor');
    node.port.onmessage = event => {
      if (event.data instanceof Float32Array) {
        try { queue.add(event.data); } catch (error) { onError(error); cancel(); }
      }
    };
    source = context.createMediaStreamSource(stream);
    source.connect(node);
    const mute = context.createGain(); mute.gain.value = 0;
    node.connect(mute).connect(context.destination);
    await context.resume();
    return { stop: async () => {
      if (stopped) return;
      stopped = true;
      source?.disconnect();
      await new Promise<void>(resolve => {
        const port = node!.port;
        const done = () => { clearTimeout(timer); port.removeEventListener('message', listener); resolve(); };
        const listener = (event: MessageEvent) => { if (event.data === 'transcription.flushed') done(); };
        const timer = setTimeout(done, 250);
        port.addEventListener('message', listener); port.postMessage('transcription.flush');
      });
      try { await queue.flush(); } finally { signal.removeEventListener('abort', cancel); await cleanup(); }
    } };
  } catch (error) { signal.removeEventListener('abort', cancel); queue.cancel(); await cleanup(); throw error; }
}

/** Serializes asynchronous resampling; captured chunks can never overtake one another. */
export class TranscriptionAudioQueue {
  private chunks: Float32Array[] = [];
  private samples = 0;
  private queue = Promise.resolve();
  private queuedSamples = 0;
  private cancelled = false;
  constructor(private readonly rate: number, private readonly send: (audio: Uint8Array) => void, private readonly onError?: (error: unknown) => void) {}

  add(chunk: Float32Array): void {
    if (this.cancelled) return;
    this.chunks.push(new Float32Array(chunk));
    this.samples += chunk.length;
    if (this.samples >= this.rate / 10) this.enqueue();
  }

  private enqueue(): void {
    if (!this.samples) return;
    const samples = new Float32Array(this.samples);
    let offset = 0;
    for (const chunk of this.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    this.chunks = []; this.samples = 0;
    this.queuedSamples += samples.length;
    if (this.queuedSamples > this.rate * 5) throw new Error('Audio processing cannot keep up.');
    this.queue = this.queue.then(async () => {
      try {
        const resampled = await resampleBuffer(samples, this.rate, 24_000);
        if (!this.cancelled) this.send(floatTo16BitPCM(resampled));
      } finally { this.queuedSamples -= samples.length; }
    });
    void this.queue.catch(error => { if (!this.cancelled) { this.cancel(); this.onError?.(error); } });
  }

  async flush(): Promise<void> { this.enqueue(); await this.queue; }
  cancel(): void { this.cancelled = true; this.chunks = []; this.samples = 0; }
}

export async function decodeTranscriptionAudio(file: File): Promise<Uint8Array> {
  if (file.size > 25 * 1024 * 1024) throw new Error('Replay files must be at most 25 MB.');
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (decoded.duration > 900) throw new Error('Replay audio must be at most 15 minutes.');
    const mono = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const input = decoded.getChannelData(channel);
      for (let i = 0; i < input.length; i++) mono[i] += input[i] / decoded.numberOfChannels;
    }
    return floatTo16BitPCM(await resampleBuffer(mono, decoded.sampleRate, 24_000));
  } finally { await context.close(); }
}

export async function replayTranscriptionAudio(audio: Uint8Array, send: (chunk: Uint8Array) => void, signal: AbortSignal): Promise<void> {
  const start = performance.now();
  for (let offset = 0; offset < audio.length; offset += 4800) {
    if (signal.aborted) return;
    send(audio.slice(offset, offset + 4800));
    const delay = Math.max(0, start + (offset + 4800) / 48 - performance.now());
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, delay);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
    });
  }
}
