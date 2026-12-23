/** Supply a synthetic microphone track to the React client in the disposable Chromium profile. */
let context: AudioContext;
let microphone: MediaStreamAudioDestinationNode;
const outputs = new Map<BaseAudioContext, AnalyserNode>();
const samples = new Float32Array(1024);
let onSpeaker: (() => void) | undefined;

/** Lose the cart receipt on every socket, then force recovery once. Only the HTTP snapshot can restore the board. */
export function disconnectOnCartReceipt(): void {
  let disconnected = false;
  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener('message', event => {
        if (typeof event.data !== 'string' || !event.data.startsWith('{')) return;

        const frame = JSON.parse(event.data);
        if (frame.type !== 'voice.tool.committed' || frame.payload?.resourceId !== 'cart') return;

        event.stopImmediatePropagation();
        if (disconnected) return;
        disconnected = true;
        this.close(4001, 'Test reconnect after cart commit');
      });
    }
  };
}

new MutationObserver(() => {
  for (const node of document.querySelectorAll<HTMLOutputElement>('output[data-resource="cart"]')) {
    const name = 'cart-visible-' + node.dataset.revision;
    if (!performance.getEntriesByName(name).length) performance.mark(name);
  }
}).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });

// The voice player sends PCM buffers to the speaker. The microphone worklet also connects
// to the destination through a silent gain node, which must not become the playback capture.
AudioNode.prototype.connect = new Proxy(AudioNode.prototype.connect, {
  apply(connect, source: AudioNode, args: unknown[]) {
    if (source instanceof AudioBufferSourceNode && args[0] === source.context.destination) {
      let analyser = outputs.get(source.context);
      if (!analyser) {
        analyser = source.context.createAnalyser();
        analyser.fftSize = samples.length;
        outputs.set(source.context, analyser);
        source.context.addEventListener('statechange', () => {
          if (source.context.state === 'closed') outputs.delete(source.context);
        });
        onSpeaker?.();
      }
      Reflect.apply(connect, source, [analyser]);
    }
    return Reflect.apply(connect, source, args);
  }
});

/** Reconnecting replaces the browser speaker context. A closed graph cannot record the new call. */
function currentSpeaker() {
  return Array.from(outputs.entries()).reverse().find(([ctx]) => ctx instanceof AudioContext && ctx.state !== 'closed');
}

type Finish = () => { start: number; rate: number; pcm: string };
type ArmedCapture = { finish: Finish } | { error: unknown };
let armed: Promise<ArmedCapture> | undefined;

/** Follow the active speaker when a reconnect replaces it, even during worklet startup. */
export function armPlayback() {
  armed = undefined;
  onSpeaker = () => {
    // A closing graph can reject addModule. Keep that result local to its graph.
    armed = startCapture().then(finish => ({ finish }), error => ({ error }));
  };
  if (currentSpeaker()) onSpeaker();
}

export async function firstPlayback() {
  if (!armed) throw new Error('No speaker output observed');
  const pending = armed;
  armed = undefined;
  onSpeaker = undefined;
  const result = await pending;
  if ('error' in result) throw result.error;
  return result.finish();
}

export async function capturePlayback() {
  finishCapture = await startCapture();
}

/** Sample the mixed speaker graph on its own audio clock. Capture never includes the microphone. */
async function startCapture(): Promise<Finish> {
  const entry = currentSpeaker();
  if (!entry) throw new Error('No active speaker graph');

  const [base, analyser] = entry;
  const ctx = base as AudioContext;
  if (!captureContexts.has(ctx)) {
    const url = URL.createObjectURL(new Blob([`registerProcessor('order-playback', class extends AudioWorkletProcessor {
      process(inputs) {
        const pcm = inputs[0]?.[0];
        if (pcm) this.port.postMessage({ frame: currentFrame, pcm });
        return true;
      }
    });`], { type: 'text/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    captureContexts.add(ctx);
  }
  const node = new AudioWorkletNode(ctx, 'order-playback', { numberOfOutputs: 0 });
  const blocks: Array<{ frame: number; pcm: Float32Array }> = [];
  let firstFrame: number | undefined;
  let start: number | undefined;
  let length = 0;
  node.port.onmessage = ({ data }: MessageEvent<{ frame: number; pcm: Float32Array }>) => {
    if (length >= ctx.sampleRate * 30) return;
    if (start === undefined) {
      firstFrame = data.frame;
      start = Date.now() + (data.frame / ctx.sampleRate - ctx.currentTime) * 1000;
    }
    length = data.frame - firstFrame! + data.pcm.length;
    if (length <= ctx.sampleRate * 30) blocks.push(data);
    else length = ctx.sampleRate * 30;
  };
  analyser.connect(node);
  return () => {
    analyser.disconnect(node);
    node.port.close();
    if (start === undefined || !length) throw new Error('No rendered audio');

    const bytes = new Uint8Array(length * 2);
    const pcm = new DataView(bytes.buffer);
    for (const block of blocks) {
      let index = (block.frame - firstFrame!) * 2;
      for (const sample of block.pcm) {
        pcm.setInt16(index, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
        index += 2;
      }
    }
    let raw = '';
    for (let at = 0; at < bytes.length; at += 8192) raw += String.fromCodePoint(...bytes.subarray(at, at + 8192));

    return { start, rate: ctx.sampleRate, pcm: btoa(raw) };
  };
}

const captureContexts = new WeakSet<AudioContext>();
let finishCapture: Finish | undefined;
export function playback() {
  if (!finishCapture) throw new Error('No playback capture started');

  const captured = finishCapture();
  finishCapture = undefined;

  return captured;
}

export function outputActive(): boolean {
  const entry = currentSpeaker();
  if (!entry) return false;
  entry[1].getFloatTimeDomainData(samples);
  return samples.some(value => Math.abs(value) > 0.002);
}

/** Wait for the prior answer to finish before a non-interrupting test turn. */
export async function waitForQuiet(quietMs = 800) {
  let lastSound = performance.now();
  const deadline = lastSound + 12000;
  do {
    await new Promise(resolve => setTimeout(resolve, 40));
    if (outputActive()) lastSound = performance.now();
    if (performance.now() - lastSound >= quietMs) return;
  } while (performance.now() < deadline);
  throw new Error('Speaker did not settle before the next utterance');
}

navigator.mediaDevices.getUserMedia = async () => {
  context = new AudioContext({ sampleRate: 24000 });
  microphone = context.createMediaStreamDestination();
  await context.resume();

  return microphone.stream;
};

export async function speak(wav: string, noise = false): Promise<number> {
  const bytes = Uint8Array.from(atob(wav), character => character.codePointAt(0)!);
  const source = context.createBufferSource();
  source.buffer = await context.decodeAudioData(bytes.buffer);
  source.connect(microphone);
  const signal = source.buffer.getChannelData(0);
  let end = signal.length;
  while (end > 0 && Math.abs(signal[end - 1]) < 0.003) end--;
  if (noise) {
    // Repeatable low-level background under the utterance. Keep the speech-end marker on the clean track.
    let seed = 17;
    for (let i = 0; i < signal.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      signal[i] += (seed / 4294967296 - 0.5) * 0.025;
    }
  }
  const trailingSilenceMs = (signal.length - end) * 1000 / source.buffer.sampleRate;

  await new Promise<void>(resolve => {
    source.onended = () => resolve();
    source.start();
  });

  return Date.now() - trailingSilenceMs;
}
