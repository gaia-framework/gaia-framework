import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { VoiceMediaPeer, VoiceMediaPeerFactory } from '../../../../../../domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceProviderConnection, VoiceProviderEvent, VoiceProviderStart } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { FAMILIAR_LIVE_MODEL } from './FamiliarLiveConfig.js';

const started = z.object({
  id: z.string().min(1),
  model: z.literal(FAMILIAR_LIVE_MODEL),
});

const creation = z.object({
  session: z.object({ id: z.string().min(1) }),
  transport: z.object({ type: z.literal('webrtc'), sdp: z.string().min(1).max(100_000) }),
});

const control = z.object({
  type: z.string(),
  client_event_id: z.string().optional(),
  session: z.unknown().optional(),
  reason: z.string().optional(),
  usage: z.object({ seconds: z.number().finite().nonnegative() }).optional(),
  error: z.object({ client_event_id: z.string().optional() }).optional(),
});

function startupError(httpStatus?: number): { code: string; message: string } {
  switch (httpStatus) {
    case 401:
    case 403:
      return { code: 'familiar_auth_failed', message: 'Familiar rejected the configured credentials.' };
    case 429:
      return { code: 'familiar_limit_reached', message: 'The Familiar account has reached a call limit.' };
    case 503:
      return { code: 'familiar_no_capacity', message: 'Familiar has no capacity. Try again in a moment.' };
    default:
      return { code: 'familiar_connection_failed', message: 'Could not connect to Familiar.' };
  }
}

export class FamiliarLiveConnection implements VoiceProviderConnection {
  private readonly peer: VoiceMediaPeer;
  private readonly abort = new AbortController();
  private readonly pendingMute = new Map<string, boolean>();
  private readonly onAbort = () => {
    void this.close();
  };
  private sessionId?: string;
  private ready = false;
  private finished = false;
  private closing?: Promise<void>;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private disconnectTimer?: ReturnType<typeof setTimeout>;
  private resolveClosed!: () => void;
  private readonly closed = new Promise<void>(resolve => {
    this.resolveClosed = resolve;
  });

  private constructor(
    private readonly input: VoiceProviderStart,
    createPeer: VoiceMediaPeerFactory,
    private readonly receive: (event: VoiceProviderEvent) => void,
  ) {
    this.peer = createPeer({
      control: value => this.onControl(value),
      audio: pcm => {
        if (this.ready && !this.finished && !this.closing)
          this.receive({ type: 'audio', pcm });
      },
      state: state => this.onState(state),
      dropped: (samples, reason) => this.receive({
        type: 'audio_discarded',
        samples,
        direction: 'input',
        reason: reason ?? 'microphone_queue_limit',
      }),
    });
  }

  static connect(
    baseUrl: string,
    apiKey: string,
    input: VoiceProviderStart,
    createPeer: VoiceMediaPeerFactory,
    receive: (event: VoiceProviderEvent) => void,
  ): FamiliarLiveConnection {
    input.signal.throwIfAborted();

    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Familiar requires an HTTPS API URL without credentials, query or fragment.');

    url.pathname = url.pathname.replace(/\/$/, '') + '/live/sessions';

    const connection = new FamiliarLiveConnection(input, createPeer, receive);
    input.signal.addEventListener('abort', connection.onAbort, { once: true });
    connection.readyTimer = setTimeout(() => connection.fail('ready'), 24_000);

    void connection.start(url, apiKey).catch(() => connection.fail('offer_or_answer'));

    return connection;
  }

  private async start(url: URL, apiKey: string): Promise<void> {
    const sdp = await this.peer.createOffer(this.abort.signal);

    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        session: {
          model: FAMILIAR_LIVE_MODEL,
          instructions: this.input.instructions,
          audio: { output: { voice: this.input.voice } },
        },
        transport: { type: 'webrtc', sdp },
      }),
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(15_000)]),
    });

    if (!response.ok) {
      this.fail('create', response.status);
      await response.body?.cancel();

      return;
    }

    const answer = creation.parse(await response.json());
    this.abort.signal.throwIfAborted();

    this.sessionId = answer.session.id;
    await this.peer.acceptAnswer(answer.transport.sdp);
  }

  private onState(state: string): void {
    if (this.finished || this.closing)
      return;

    if (state === 'connected') {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = undefined;
    } else if (state === 'disconnected' && !this.disconnectTimer) {
      this.disconnectTimer = setTimeout(() => this.fail('media_disconnected'), 8_000);
    } else if (state === 'failed' || state === 'closed') {
      this.fail('media');
    }
  }

  private onControl(value: unknown): void {
    if (this.finished)
      return;

    const parsed = control.safeParse(value);
    if (!parsed.success)
      return;

    const event = parsed.data;

    switch (event.type) {
      case 'session.started':
        this.onSessionStarted(event.session);
        break;
      case 'session.input_audio.muted':
      case 'session.input_audio.unmuted':
        this.acknowledgeMute(event.client_event_id, event.type === 'session.input_audio.muted');
        break;
      case 'session.usage.updated':
        if (event.usage)
          this.receive({ type: 'usage', seconds: event.usage.seconds, final: false });
        break;
      case 'session.closed':
        if (event.usage)
          this.receive({ type: 'usage', seconds: event.usage.seconds, final: true });

        this.finish(event.reason === 'expired' ? 'expired' : undefined);
        break;
      case 'error': {
        const id = event.error?.client_event_id;
        if (id && this.pendingMute.delete(id))
          this.receive({
            type: 'error',
            code: 'familiar_command_failed',
            message: 'Familiar rejected the microphone command.',
            fatal: false,
            commandId: id,
          });
        break;
      }
    }
  }

  private onSessionStarted(value: unknown): void {
    if (this.ready || this.closing)
      return;

    const session = started.safeParse(value);
    if (!session.success || session.data.id !== this.sessionId) {
      this.fail('session_identity');

      return;
    }

    this.ready = true;
    clearTimeout(this.readyTimer);
    this.peer.setMicrophoneMuted(false);
    this.receive({
      type: 'ready',
      providerSessionId: session.data.id,
      model: session.data.model,
      voice: this.input.voice,
      sampleRate: 24_000,
    });
  }

  private acknowledgeMute(commandId: string | undefined, muted: boolean): void {
    if (!commandId || this.pendingMute.get(commandId) !== muted)
      return;

    this.pendingMute.delete(commandId);
    this.receive({
      type: 'ack',
      commandId,
      commandType: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute',
    });
  }

  private fail(stage: string, httpStatus?: number): void {
    if (this.finished || this.closing)
      return;

    this.receive({ type: 'error', ...startupError(httpStatus), fatal: true, diagnostic: { stage, httpStatus } });
    this.finish();
  }

  appendAudio(pcm: Uint8Array): void {
    if (this.ready && !this.finished && !this.closing)
      this.peer.appendAudio(pcm);
  }

  appendContext(): void {
    // Familiar only accepts audio during a call.
  }

  setMicrophoneMuted(muted: boolean, commandId: string): void {
    if (!this.ready || this.finished || this.closing)
      throw new Error('Familiar is not ready.');

    this.peer.setMicrophoneMuted(muted);
    this.peer.sendControl({ type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute', event_id: commandId });
    this.pendingMute.set(commandId, muted);

    if (this.pendingMute.size > 64) {
      const oldest = this.pendingMute.keys().next();
      if (!oldest.done)
        this.pendingMute.delete(oldest.value);
    }
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      try {
        if (!this.finished && this.peer.controlReady) {
          this.peer.sendControl({ type: 'session.close' });
          await Promise.race([this.closed, delay(750, undefined, { ref: false })]);
        }
      } catch {
        // Tear down local media even if the provider has already disconnected.
      } finally {
        this.finish();
      }
    });

    return this.closing;
  }

  private finish(reason?: 'expired'): void {
    if (this.finished)
      return;

    this.finished = true;
    clearTimeout(this.readyTimer);
    clearTimeout(this.disconnectTimer);
    this.input.signal.removeEventListener('abort', this.onAbort);
    this.abort.abort();
    this.pendingMute.clear();
    this.peer.close();
    this.resolveClosed();
    this.receive({ type: 'closed', reason });
  }
}
