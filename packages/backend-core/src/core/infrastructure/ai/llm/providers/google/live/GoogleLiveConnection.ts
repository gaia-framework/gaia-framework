import { randomUUID } from 'node:crypto';
// Live Interactions uses WebSocket events. Keep its types separate from the SDK that serves Gemini and Vertex requests.
import type { ClientEvent, ServerEvent } from '@google/genai-live-types';
import WebSocket from 'ws';
import type { VoiceConnectionObserver } from '../../../../../../application/services/voice/session/VoiceConnectionDiagnostics.js';
import type {
  VoiceContextKind,
  VoiceTaskAnnouncement,
  VoiceProviderConnection,
  VoiceProviderEvent,
  VoiceProviderStart,
} from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { GoogleLiveAudio, GoogleLiveAudioError } from './GoogleLiveAudio.js';
import { createGoogleInteraction, GoogleLiveTasks, type Delivery } from './GoogleLiveTasks.js';

interface Settings {
  key: string;
  thinking?: 'low' | 'medium' | 'high';
  video: boolean;
  observe?: VoiceConnectionObserver;
}

type Caption = { speaker: 'user' | 'assistant'; at: number; text: string };
type PendingQuestion = { prompt: string; rejected: boolean; tail?: { channel: Caption; until: number } };
type WireEvent = ServerEvent & {
  usage?: { total_audio_seconds?: number; total_audio_video_seconds?: number };
};

function connect(key: string): WebSocket {
  return new WebSocket('wss://generativelanguage.googleapis.com/v1beta/interactions/live', {
    headers: { 'x-goog-api-key': key },
    perMessageDeflate: false,
    handshakeTimeout: 10_000,
    maxPayload: 2 * 1024 * 1024,
  });
}

/** The worker owns a single, non-stored interaction. No Google tokens or video frames enter chat history. */
export class GoogleLiveConnection implements VoiceProviderConnection {
  private socket!: WebSocket;
  private readonly audio: GoogleLiveAudio;
  private readonly tasks: GoogleLiveTasks;
  private readonly duplex: boolean;
  private readonly captions = new Map<string, Caption>();
  private readonly deferred: Array<{ event: ClientEvent; delivery?: Delivery }> = [];
  private resolveClose!: () => void;
  private readonly done = new Promise<void>((resolve) => {
    this.resolveClose = resolve;
  });
  private readonly abort = () => {
    void this.close();
  };
  private startup?: NodeJS.Timeout;
  private clock?: NodeJS.Timeout;
  private shutdown?: NodeJS.Timeout;
  private id?: string;
  private began = 0;
  private lastVideo = -Infinity;
  private connected = false;
  private muted = false;
  private speechAudio = false;
  private question?: PendingQuestion;
  private drainStarted?: number;
  private closing = false;
  private finished = false;

  constructor(
    private readonly settings: Settings,
    private readonly input: VoiceProviderStart,
    private readonly receive: (event: VoiceProviderEvent) => void,
    private readonly open: (key: string) => WebSocket = connect,
  ) {
    input.signal.throwIfAborted();
    this.duplex = input.model === 'gemini-live-duplex-1';
    this.audio = new GoogleLiveAudio(
      receive,
      (data) => this.send({ event_type: 'input.audio.append', data }),
      this.duplex && input.clientPacedAudio,
    );
    this.tasks = new GoogleLiveTasks(
      this.duplex,
      (event, id) => this.send(event, id),
      receive,
      () => this.clearQuestion(),
    );
    input.signal.addEventListener('abort', this.abort, { once: true });
    this.start();
  }

  private start(): void {
    const socket = (this.socket = this.open(this.settings.key));
    this.startup = setTimeout(() => this.fail('timeout', true), 18_000);

    socket.once('open', () => {
      if (this.closing || this.finished || socket !== this.socket) return;

      this.send(
        this.id
          ? { event_type: 'interaction.connect', id: this.id }
          : createGoogleInteraction(this.input, this.settings.thinking ?? 'low'),
      );
    });
    socket.on('message', (raw) => {
      if (this.finished || socket !== this.socket) return;

      try {
        const payload = JSON.parse(raw.toString());
        for (const event of payload.events ?? [payload]) {
          if (this.finished || socket !== this.socket) break;
          this.handle(event);
        }
      } catch (error) {
        if (error instanceof GoogleLiveAudioError) this.fail(error.reason, error.reason === 'audio_backlog');
        else this.fail('invalid_event');
      }
    });
    socket.on('error', () => {
      if (socket === this.socket && !this.closing) this.fail('connection', true);
    });
    socket.once('close', (code) => {
      if (this.finished || socket !== this.socket) return;
      if (this.closing) return this.finish();
      const planned = this.drainStarted !== undefined && this.connected && code === 1000;
      this.settings.observe?.('voice.provider.websocket.state', {
        status: 'disconnected',
        closeRequested: planned,
        wsCloseCode: code,
      });
      if (!planned) return this.fail('disconnected', true, code === 1006);

      clearTimeout(this.startup);
      this.connected = false;
      this.audio.resetInput();
      this.flushCaptions();
      try {
        this.start();
      } catch {
        this.fail('connection', true);
      }
    });
  }

  private drain(): void {
    if (this.closing || this.drainStarted !== undefined) return;
    if (!this.connected) return this.fail('invalid_session');

    this.drainStarted = performance.now();

    // Give Google a chance to close normally. If it lingers, detach like the
    // SDK so queued approvals and task replies never wait indefinitely.
    const socket = this.socket;
    this.startup = setTimeout(() => {
      if (this.closing || this.finished || socket !== this.socket) return;

      this.startup = setTimeout(() => this.fail('timeout', true), 2_000);
      if (socket.readyState === WebSocket.OPEN) {
        this.send({ event_type: 'interaction.disconnect' });
        socket.close(1000);
      }
    }, 1_000);
  }

  private ready(): void {
    clearTimeout(this.startup);
    this.connected = true;
    if (this.drainStarted !== undefined) {
      this.settings.observe?.('voice.provider.websocket.state', {
        status: 'connected',
        recovered: true,
        elapsedMs: performance.now() - this.drainStarted,
      });
      this.drainStarted = undefined;
    }
    for (const { event, delivery } of this.deferred.splice(0)) this.send(event, delivery);
    if (this.clock || this.finished) return;

    this.began = performance.now();
    this.clock = setInterval(() => {
      if (this.connected) {
        if (this.question && this.tasks.holdsOutput) this.discardQuestion();
        const tail = this.question?.tail;
        if (this.question && tail && this.audio.hasApprovalAudio && performance.now() >= tail.until)
          this.reviewQuestion(tail.channel, '', this.question);
        this.audio.tick(this.elapsed(), this.duplex, !!this.question);
      }
    }, 10);
    this.receive({
      type: 'ready',
      providerSessionId: randomUUID(),
      sampleRate: 24_000,
      model: this.input.model,
      voice: this.input.voice,
    });
  }

  private elapsed(): number {
    return Math.max(0, Math.floor(performance.now() - this.began));
  }

  private handle(event: WireEvent): void {
    switch (event.event_type) {
      case 'interaction.created':
        if (!event.interaction_id || this.id) return this.fail('invalid_session');
        this.id = event.interaction_id;
        this.ready();
        break;
      case 'interaction.connected':
        if (!this.id || this.connected) return this.fail('invalid_session');
        this.ready();
        break;
      case 'interaction.requires_reconnection':
        this.drain();
        break;
      case 'interaction.status_update':
        if (event.status === 'failed') return this.fail('provider');
        if (event.usage) this.usage(event.usage, false);
        break;
      case 'interaction.cancelled':
      case 'interaction.completed':
        this.usage(event.usage, true);
        this.finish();
        break;
      case 'error':
        this.fail(/prepayment credits are depleted/i.test(event.error?.message ?? '') ? 'credits' : 'provider');
        break;
      case 'output.interrupted':
        // An interruption can precede caller speech or occur without it.
        // Drop buffered output, but wait for a user transcript to lift a hold.
        this.audio.clear();
        if (this.question) this.question.tail = undefined;
        this.speechAudio = false;
        for (const [id, channel] of this.captions)
          if (channel.speaker === 'assistant') this.captions.delete(id);
        this.receive({ type: 'interrupted' });
        break;
      case 'output.audio.start':
        this.audio.begin(this.elapsed());
        break;
      case 'output.audio.append':
        if (event.data && !this.closing && !this.tasks.holdsOutput) this.play(event.data);
        break;
      case 'output.transcript.start':
        if (!this.closing && event.transcript_id && (event.source === 'user' || event.source === 'model')) {
          if (this.captions.size >= 16) return this.fail('transcript_limit');
          const user = event.source === 'user';
          if (user) {
            if (this.tasks.approvalPrompt && !this.question && this.audio.playingApproval)
              this.clearQuestion();
            else this.discardQuestion();
            this.tasks.callerStarted();
          }

          // Duplex can keep the same transcript ID from filler into the answer.
          // Suppress only the deltas that arrive while speech is held.
          this.captions.set(event.transcript_id, {
            speaker: user ? 'user' : 'assistant',
            at: user ? this.elapsed() : this.audio.position,
            text: '',
          });
        }
        break;
      case 'output.transcript.delta':
        if (event.transcription_type === 'final' && event.transcript_id && event.text)
          this.caption(event.transcript_id, event.text);
        break;
      case 'output.transcript.stop':
        if (event.transcript_id) {
          this.caption(event.transcript_id, '');
          this.captions.delete(event.transcript_id);
        }
        break;
      case 'function_call':
        if (!this.closing) {
          this.tasks.invoke(event, this.elapsed());
          this.discardHeldText();
        }
        break;
      // step.* may echo audio/video or contain private reasoning. Never project them.
    }
  }

  private play(data: string): void {
    if (this.question?.rejected) return;
    this.speechAudio = this.audio.enqueue(data, !!this.question);
    if (!this.speechAudio && this.question) {
      // A long monologue is not an approval question. Drop it without
      // overflowing the normal playout queue or ending the interaction.
      this.question.rejected = true;
      this.audio.clear();
    }
  }

  private discardQuestion(): void {
    if (!this.question) return;
    this.question = undefined;
    this.audio.clear();
    this.speechAudio = false;
    for (const channel of this.captions.values()) if (channel.speaker === 'assistant') channel.text = '';
  }

  private caption(id: string, text: string): void {
    const channel = this.captions.get(id);
    if (!channel) return;
    if (channel.speaker === 'assistant' && this.tasks.holdsOutput) {
      channel.text = '';
      return;
    }
    if (channel.speaker === 'user') {
      if (!text) return;
      channel.text = text;
      this.emitCaption(channel, this.elapsed());
      return;
    }

    if (this.question) {
      this.reviewQuestion(channel, text, this.question);
      return;
    }

    // Model text can arrive just before the audio it describes. Keep at most
    // one pending phrase, flushing it at the next audio boundary or stop.
    if (channel.text && (this.audio.position > channel.at || !text || channel.text.length > 4096)) {
      this.emitCaption(channel, this.audio.position);
      if (this.tasks.holdsOutput) return;
    }

    if (!text && this.speechAudio) this.tasks.assistantCaption('', true);
    channel.text += text;
  }

  // Duplex can say an inferred answer while the tool is still blocked. Hold
  // only approval speech (including its captions and recording) until we
  // have a single question or the prepared Activity instruction. A statement
  // followed by a question, such as an answer and "Want more?", must not pass.
  private reviewQuestion(channel: Caption, text: string, question: PendingQuestion): void {
    const end = /[?？؟]/u;
    if (text && !end.test(channel.text)) {
      if (channel.text.length + text.length <= 4096) channel.text += text;
      else question.rejected = true;
      // Final words can precede their PCM. Leave room for the last syllable
      // without waiting several seconds for transcript.stop. An earlier
      // boundary, decision or interruption still takes precedence.
      if (end.test(channel.text)) question.tail = { channel, until: performance.now() + 500 };
      return;
    }

    question.tail = undefined;
    const phrase = channel.text.trim();
    const exact = phrase && phrase.toLowerCase() === question.prompt.trim().toLowerCase();
    // A guessed result phrased as a question is still a guess. For the
    // English approval template, only accept an explicit approval question
    // when the model paraphrases it. Exact prompts work in any language.
    const single =
      end.test(question.prompt) &&
      /^[^.!?。！？؟]+[?？؟]$/u.test(phrase) &&
      /^((so|okay|ok),?\s+)?(do you approve|approve|can i|may i|should i|do i have your approval)\b/iu.test(
        phrase,
      );
    if (!question.rejected && this.audio.hasApprovalAudio && (exact || single)) {
      this.question = undefined;
      channel.at = this.audio.releaseApproval(this.elapsed());
      this.emitCaption(channel, this.audio.position);
      this.tasks.assistantCaption('', true);
      return;
    }

    channel.text = '';
    question.rejected = false;
    this.audio.clear();
    this.speechAudio = false;
  }

  private emitCaption(channel: Caption, position: number): void {
    const endMs = Math.max(position, channel.at + 1);
    this.receive({
      type: 'transcript',
      speaker: channel.speaker,
      text: channel.text,
      id: randomUUID(),
      startMs: channel.at,
      endMs,
    });
    if (channel.speaker === 'assistant' && this.speechAudio) this.tasks.assistantCaption(channel.text);
    channel.text = '';
    channel.at = endMs;
  }

  private clearQuestion(): void {
    this.discardQuestion();
    // The same transcript ID can span both the question and the answer.
    // Keep it open, but discard stale words and unplayed question audio.
    for (const channel of this.captions.values()) {
      if (channel.speaker === 'assistant') channel.text = '';
    }
    if (!this.speechAudio) return;

    this.audio.clear();
    this.speechAudio = false;
    this.receive({ type: 'interrupted' });
  }

  private discardHeldText(): void {
    if (!this.tasks.holdsOutput) return;

    // A result may release the hold before the next transcript delta.
    // Keep the ID for the answer but never prepend unsent filler to it.
    for (const channel of this.captions.values()) if (channel.speaker === 'assistant') channel.text = '';
  }

  private flushCaptions(): void {
    for (const id of this.captions.keys()) {
      this.caption(id, '');
      this.captions.delete(id);
    }
  }

  private usage(usage: WireEvent['usage'], final: boolean): void {
    // Live 1 bills by tokens. Only Duplex exposes cumulative audio and audio/video duration.
    const duration = (usage?.total_audio_seconds ?? 0) + (usage?.total_audio_video_seconds ?? 0);
    const seconds = duration > 0 ? duration : this.elapsed() / 1000;
    this.receive({ type: 'usage', seconds, final });
  }

  private send(event: ClientEvent, delivery?: Delivery): void {
    if (this.finished) return;

    // A warm socket is not usable until interaction.connected. Queue only
    // unsent control events, never captured audio/video or acknowledged work.
    if (
      (event.event_type === 'input' || event.event_type === 'function_result') &&
      (!this.connected || this.drainStarted !== undefined || this.socket.readyState !== WebSocket.OPEN)
    ) {
      // A best-effort wait notice would be stale after a reconnect.
      if (event.event_type === 'input' && event.mode === 'silent' && !delivery) return;
      if (this.deferred.length >= 32) return this.fail('congestion', true);

      this.deferred.push({ event, delivery });
      return;
    }

    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 512_000) return this.fail('congestion', true);

    // A final transcript can precede the first PCM for an update. In that
    // order the caption alone must never mute the answer that follows it.
    if (event.event_type === 'function_result' && delivery) {
      this.discardQuestion();
      this.speechAudio = false;
      const prompt = this.tasks.approvalPrompt;
      if (prompt && !this.tasks.holdsOutput) {
        this.audio.clear();
        this.question = { prompt, rejected: false };
      }
    }
    const socket = this.socket;
    socket.send(JSON.stringify(event), (error) => {
      if (this.finished || socket !== this.socket) return;
      if (error) return this.fail('send', true);
      if (!delivery) return;

      for (const commandId of typeof delivery === 'string' ? [delivery] : delivery)
        this.receive({ type: 'ack', commandId, commandType: event.event_type });
    });
  }

  appendAudio(pcm: Uint8Array): void {
    if (this.connected && !this.muted && !this.closing) this.audio.append(pcm);
  }

  appendVideo(jpeg: string): void {
    if (!this.settings.video || !this.connected || this.closing || this.socket.bufferedAmount > 32_768)
      return;

    const now = performance.now();
    if (now - this.lastVideo < 1000) return;
    this.lastVideo = now;
    this.send({ event_type: 'input.video.append', mime_type: 'image/jpeg', data: jpeg });
  }

  appendContext(
    kind: VoiceContextKind,
    content: string,
    delegationId: string | null,
    commandId: string,
    announcement?: VoiceTaskAnnouncement,
  ): void {
    if (this.closing) return;
    this.tasks.context(kind, content, delegationId, commandId, announcement);
    this.discardHeldText();
  }

  setMicrophoneMuted(muted: boolean, commandId: string): void {
    this.muted = muted;
    this.audio.resetInput();
    this.receive({ type: 'ack', commandType: 'mute', commandId });
  }

  private fail(reason: string, recoverable = false, transportLost = false): void {
    if (this.finished) return;
    if (!this.closing) {
      const initialStage = this.id ? 'interaction_resume' : 'interaction_create';
      const stage = this.connected ? 'interaction_stream' : initialStage;
      this.receive({
        diagnostic: { stage },
        type: 'error',
        code: 'google_live_' + reason,
        ...(transportLost && this.connected && { transportLost: true as const }),
        message: 'Google Live could not continue this call.',
        fatal: true,
        recoverable: recoverable && !!this.id,
      });
    }
    this.finish();
  }

  close(): Promise<void> {
    if (this.finished || this.closing) return this.done;

    this.closing = true;
    clearInterval(this.clock);
    this.tasks.close();
    if (this.connected && this.socket.readyState === WebSocket.OPEN) {
      this.shutdown = setTimeout(() => this.finish(), 2_000);
      this.send({ event_type: 'interaction.complete' });
    } else this.finish();

    return this.done;
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.connected = false;
    this.input.signal.removeEventListener('abort', this.abort);
    clearTimeout(this.startup);
    clearTimeout(this.shutdown);
    clearInterval(this.clock);
    this.tasks.close();
    this.deferred.length = 0;
    this.flushCaptions();
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
    else if (this.socket.readyState !== WebSocket.CLOSED) this.socket.terminate();
    this.resolveClose();
    this.receive({ type: 'closed' });
  }
}
