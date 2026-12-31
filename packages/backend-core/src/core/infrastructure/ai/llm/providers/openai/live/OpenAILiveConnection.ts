import OpenAI from 'openai';
import { OpenAILiveResponsesDelegation } from './OpenAILiveResponsesDelegation.js';
import { LiveWS } from 'openai/resources/live/ws';
import type { ClientEvent } from 'openai/resources/live/live';
import { OpenAILiveReceiptPlayback, parseCommittedReceipt, renderOpenAIReceipt } from './OpenAILiveReceiptPlayback.js';
import { assertLiveContextBudget } from './OpenAILiveTextEncoding.js';
import type { VoiceContextKind, VoiceProviderConnection, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { mapLiveEvent } from './OpenAILiveEventMapper.js';

const MAX_BUFFERED_BYTES = 96_000;

export class OpenAILiveConnection implements VoiceProviderConnection {
  private readonly receipts: OpenAILiveReceiptPlayback;
  private readonly receive: (event: VoiceProviderEvent) => void;
  private readonly socket: LiveWS;
  private readonly responses?: OpenAILiveResponsesDelegation;
  private ready = false;
  private closing = false;
  private closed = false;
  private finishClose: () => void = () => undefined;
  private readonly closedPromise = new Promise<void>(resolve => {
    this.finishClose = resolve;
  });
  private readonly startupTimer: ReturnType<typeof setTimeout>;
  private readonly abort: () => void;

  constructor(
    client: OpenAI,
    private readonly input: VoiceProviderStart,
    sink: (event: VoiceProviderEvent) => void
  ) {
    input.signal.throwIfAborted();
    this.receipts = new OpenAILiveReceiptPlayback(renderOpenAIReceipt(client, input.voice), sink);
    this.receive = event => this.receipts.observe(event);
    const backend = input.responsesPlan ? OpenAILiveResponsesDelegation.forPlan(input.responsesPlan) : input.responsesBackend;
    if (input.session?.delegationMode === 'responses' && !backend) throw new Error('Missing Responses settings');
    if (backend) this.responses = new OpenAILiveResponsesDelegation(backend,
      command => this.send(command), () => this.fail('live_responses_protocol_error'),
      (id, offsetMs) => this.receive({ type: 'delegation', id, offsetMs }),
      active => {
        if (!this.closed && !this.closing) this.receive({ type: 'delegation_pending', active });
      });
    this.socket = new LiveWS(client, {
      reconnect: null,
      maxQueueSize: MAX_BUFFERED_BYTES,
      maxPayload: 512_000,
      perMessageDeflate: false,
      handshakeTimeout: 15_000
    });
    this.abort = () => {
      void this.close();
    };
    input.signal.addEventListener('abort', this.abort, { once: true });
    this.startupTimer = setTimeout(() => this.fail('live_startup_timeout', true), 20_000);
    this.socket.on('event', event => {
      if (this.closed)
        return;

      if (this.responses?.handle(event)) return;
      for (const mapped of mapLiveEvent(event, this.responses ? 'responses' : 'client'))
        this.deliver(mapped);
    });
    this.socket.on('error', error => {
      // Provider command errors arrive through the typed event stream; do not deliver twice.
      if (!error.error)
        this.fail('live_transport_error', true);
    });
    this.socket.socket.on('close', code => this.finish(code === 1006 && this.ready && !this.closing));
    this.socket.socket.on('open', () => this.start());
  }

  private start(): void {
    if (this.closing || this.input.signal.aborted) {
      void this.close();

      return;
    }

    this.socket.send({
      type: 'session.start',
      event_id: 'gaia-start',
      session: {
        model: this.input.model,
        store: false,
        delegation: this.responses?.config() ?? { type: 'client' },
        instructions: this.input.instructions,
        audio: { format: { type: 'audio/pcm', rate: 24_000 }, output: { voice: this.input.voice } },
        input: this.input.history.map(message => message.role === 'user'
          ? { role: 'user', content: [{ type: 'input_text', text: message.text }] }
          : { role: 'assistant', content: [{ type: 'output_text', text: message.text }] }),
      }
    });
  }

  private deliver(event: VoiceProviderEvent): void {
    if (event.type === 'closed') {
      this.finish();

      return;
    }
    if (event.type === 'ready') {
      if (event.model !== this.input.model || event.voice !== this.input.voice || event.sampleRate !== 24_000) {
        this.fail('live_configuration_mismatch');

        return;
      }

      if (this.closing)
        return;

      this.ready = true;
      clearTimeout(this.startupTimer);
    }

    if (event.type === 'error' && !this.ready)
      event = { ...event, fatal: true };

    this.receive(event);

    if (event.type === 'error' && event.fatal)
      void this.close();
  }

  appendAudio(pcm: Uint8Array): void {
    if (pcm.byteLength === 0 || pcm.byteLength % 2 !== 0 || pcm.byteLength > 4_800) {
      throw new Error('Live audio requires complete PCM samples in chunks of at most 100 ms');
    }

    this.send({ type: 'session.input_audio.append', audio: Buffer.from(pcm).toString('base64') });
  }

  appendContext(
    kind: VoiceContextKind,
    content: string,
    delegationId: string | null,
    commandId: string
  ): void {
    if (kind === 'reply') {
      this.receipts.playReply(commandId, content, text => {
        this.send({ type: 'session.thinking.append', content: JSON.stringify({ applicationReadback: text }),
          delegation_id: this.responses ? null : delegationId, event_id: 'context-' + commandId });
      }, 'verified', () => this.send({ type: 'session.instructions.append', content: this.receipts.captions.instructions(content),
        delegation_id: this.responses ? null : delegationId, event_id: 'readback-' + commandId }));
      return;
    }
    if (kind === 'receipt') {
      this.receipts.play(commandId, parseCommittedReceipt(content), (text, current) => {
        if (current) {
          const contextId = 'context-' + commandId;
          this.send({ type: 'session.thinking.append', content: JSON.stringify({ applicationReadback: text }),
            delegation_id: this.responses ? null : delegationId, event_id: contextId });
        }
        this.responses?.observeCommentary(delegationId, text, commandId);
      });
      return;
    }

    if (kind === 'thinking' && this.responses?.consumeReviewedCall(delegationId, commandId))
      return;

    assertLiveContextBudget(content);
    if (kind === 'commentary') this.receipts.resume();
    this.send({ type: `session.${kind}.append`, content,
      delegation_id: this.responses ? null : delegationId, event_id: commandId });
    if (kind === 'commentary') this.responses?.observeCommentary(delegationId, content, commandId);
  }

  setMicrophoneMuted(muted: boolean, commandId: string): void {
    this.send({ type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute', event_id: commandId });
  }

  private send(event: ClientEvent): void {
    if (!this.ready || this.closing || this.closed)
      throw new Error('Live session is not ready');

    if (this.socket.socket.platformSocket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.fail('live_audio_overload', true);

      throw new Error('Live output transport is overloaded');
    }

    this.socket.send(event);
  }

  private fail(code: string, recoverable = false): void {
    if (this.closed)
      return;

    this.receive({
      type: 'error',
      code,
      message: 'The voice provider connection could not continue.',
      fatal: true,
      recoverable
    });
    this.finish();
  }

  private finish(transportLost = false): void {
    if (this.closed)
      return;

    this.closed = true;
    this.receipts.close();
    this.responses?.close();
    clearTimeout(this.startupTimer);
    this.input.signal.removeEventListener('abort', this.abort);
    this.socket.socket.platformSocket.terminate();
    this.finishClose();
    this.receive(transportLost ? { type: 'closed', transportLost: true } : { type: 'closed' });
  }

  async close(): Promise<void> {
    if (this.closed)
      return;
    if (this.closing)
      return this.closedPromise;

    this.closing = true;
    this.receipts.close();
    this.responses?.close();
    clearTimeout(this.startupTimer);

    if (!this.ready || this.socket.socket.readyState !== 1) {
      this.finish();

      return;
    }

    this.socket.send({ type: 'session.close', event_id: 'gaia-close' });
    const deadline = setTimeout(() => this.finish(), 3_000);

    try {
      await this.closedPromise;
    } finally {
      clearTimeout(deadline);
    }
  }
}
