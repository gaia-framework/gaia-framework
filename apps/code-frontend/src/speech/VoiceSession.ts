import type {
  CallLine,
  CodeSpeechClient,
  VoiceChoice,
  VoiceTarget,
} from '@gaia-framework/code-preview-client';
import { bytes } from './settings/Preferences.ts';
import { inputLevel, loadMicrophone, openMicrophone } from './audio/Microphone.ts';
import { exchangeFrame } from './audio/exchangeFrame.ts';

type Observer = {
  connected: () => void;
  microphoneLost: () => void;
  microphonePaused?: (paused: boolean) => void;
  recovering?: (value: boolean) => void;
  inputLevel?: (level: number) => void;
  finishing: () => void;
  task: (id: string) => void;
  line: (message: CallLine) => void;
  failed: (message: string) => void;
};

const frameTime = 100;

export class VoiceSession {
  private readonly api: CodeSpeechClient;
  private readonly observer: Observer;
  private readonly context = new AudioContext({ sampleRate: 24000 });
  private readonly controller = new AbortController();
  private readonly sources = new Set<AudioBufferSourceNode>();
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private mic?: MediaStreamAudioSourceNode;
  private frames: Int16Array[] = [];
  private next = 0;
  private id?: string;
  private clock?: number;
  private ready = false;
  private sequence = 0;
  private timeout?: number;
  private ending?: string;
  private generation = 0;

  constructor(api: CodeSpeechClient, observer: Observer) {
    this.api = api;
    this.observer = observer;
  }

  async begin(target: { sessionId: string } | { newTask: VoiceTarget }, choice: VoiceChoice) {
    await this.context.resume();
    if (this.closed) return;
    await loadMicrophone(this.context);
    if (this.closed) return;
    await this.unmute();
    if (this.closed) return;
    const { id } = await this.api.start(target, choice, this.controller.signal);
    if (this.closed) {
      await this.api.stop(id).catch(() => undefined);
      return;
    }
    this.id = id;
    this.timeout = window.setTimeout(() => {
      if (!this.ready) this.fail('Could not connect to this voice model. Try a different model in Settings.');
    }, 20000);
    void this.exchange(id);
  }

  private get closed() {
    return this.controller.signal.aborted;
  }

  async unmute() {
    if (this.closed || this.ending || this.stream) return;
    const generation = ++this.generation;
    if (this.context.state !== 'running') await this.context.resume();
    if (this.closed || this.generation !== generation) return;
    const stream = await openMicrophone();
    if (this.closed || this.generation !== generation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    try {
      this.attach(stream);
    } catch (error) {
      this.mute();
      throw error;
    }
  }

  private attach(stream: MediaStream) {
    const lost = () => {
      if (this.stream !== stream || this.closed || this.ending) return;
      // Never switch to a different microphone without explicit unmute.
      this.mute();
      this.observer.microphoneLost();
    };
    const tracks = stream.getTracks();
    if (!tracks.length || tracks.some((track) => track.readyState === 'ended')) {
      throw new DOMException('Microphone disconnected', 'NotReadableError');
    }
    const checkInput = () => {
      if (this.stream !== stream) return;
      this.observer.microphonePaused?.(tracks.every((track) => track.muted));
    };
    for (const track of tracks) {
      track.onended = lost;
      track.onmute = track.onunmute = checkInput;
    }
    checkInput();
    this.mic = this.context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(this.context, 'code-microphone', { numberOfOutputs: 0 });
    this.capture = node;
    node.onprocessorerror = lost;
    node.port.onmessage = ({ data }: { data: Int16Array }) => {
      if (this.capture !== node || !this.ready || this.closed) return;
      if (this.frames.length >= 80)
        return this.fail('Audio could not reach the server. Check your connection.');
      this.observer.inputLevel?.(inputLevel(data));
      this.frames.push(data);
    };
    this.mic.connect(node);
  }

  mute() {
    this.generation++;
    this.stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.onmute = track.onunmute = null;
      track.stop();
    });
    this.stream = undefined;
    this.mic?.disconnect();
    this.mic = undefined;
    if (this.capture) {
      this.capture.port.onmessage = null;
      this.capture.onprocessorerror = null;
    }
    this.capture?.port.postMessage('stop');
    this.capture?.port.close();
    this.capture?.disconnect();
    this.capture = undefined;
    this.frames = [];
  }

  private interrupt() {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.next = 0;
  }

  private play(pcm: string) {
    const samples = new Int16Array(bytes(pcm).buffer);
    if (this.next - this.context.currentTime > 45) throw new Error('Playback fell behind');
    const buffer = this.context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
      if (this.ending && !this.sources.size) this.fail(this.ending);
    };
    if (this.next < this.context.currentTime) this.next = this.context.currentTime + 0.18;
    source.start(this.next);
    this.next += buffer.duration;
  }

  private outgoing?: string;

  submit(text: string) {
    if (!this.ready || this.closed || this.ending || this.outgoing || !text.trim()) return false;
    this.outgoing = text.trim();
    return true;
  }

  private async exchange(id: string) {
    const { signal } = this.controller;
    const text = this.outgoing;
    this.outgoing = undefined;
    const frames = text ? [] : this.frames.splice(0, 5);
    const pcm = frames.length
      ? btoa(frames.map((frame) => String.fromCodePoint(...new Uint8Array(frame.buffer))).join(''))
      : undefined;
    const frame = { id, sequence: this.sequence, pcm, text };
    const input = this.generation;
    try {
      const result = await exchangeFrame(
        this.api,
        frame,
        signal,
        this.observer.recovering,
        () => this.generation === input,
      );
      if (this.closed) return;
      this.acceptFrame(id, result);
    } catch {
      if (this.closed) return;
      this.finishPlayback(
        pcm && input !== this.generation
          ? 'The microphone changed while reconnecting. Check the task before starting another call.'
          : 'Voice connection lost. Check the task before repeating a command.',
      );
    }
  }

  private acceptFrame(id: string, result: Awaited<ReturnType<CodeSpeechClient['exchange']>>) {
    this.sequence++;
    if (result.sessionId) this.observer.task(result.sessionId);
    for (const event of result.events) {
      if (event.type === 'audio') this.play(event.pcm);
      else if (event.type === 'interrupted') this.interrupt();
      else if (event.type === 'transcript') this.observer.line(event);
      else if (event.type === 'error') return this.finishPlayback(event.message);
    }
    if (result.closed) return this.finishPlayback('The voice connection ended. Reconnect to continue.');
    if (result.ready && !this.ready) {
      this.ready = true;
      this.observer.connected();
    }
    this.clock = window.setTimeout(() => void this.exchange(id), this.frames.length ? 0 : frameTime);
  }

  // A server close can share a batch with the last words. Release capture
  // immediately and let scheduled audio finish. End call still stops now.
  private finishPlayback(message: string) {
    if (this.closed || this.ending) return;
    if (!this.sources.size) return this.fail(message);
    this.ending = message;
    this.mute();
    this.observer.finishing();
    window.clearTimeout(this.timeout);
    const remaining = Math.max(0, this.next - this.context.currentTime);
    this.timeout = window.setTimeout(() => this.fail(message), remaining * 1000 + 1500);
  }

  private fail(message: string) {
    if (this.closed) return;
    this.close();
    this.observer.failed(message);
  }

  close() {
    if (this.closed) return;
    this.controller.abort();
    window.clearTimeout(this.clock);
    window.clearTimeout(this.timeout);
    this.mute();
    this.interrupt();
    void this.context.close().catch(() => undefined);
    if (this.id) void this.api.stop(this.id).catch(() => undefined);
  }
}
